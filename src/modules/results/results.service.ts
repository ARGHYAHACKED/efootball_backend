import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import { MatchStatus, NotificationType, ResultStatus, Role } from '@kickoff/shared';
import { Match, type MatchDocument } from '../matches/schemas/match.schema.js';
import { MatchEvidence, MatchResult, type MatchEvidenceDocument, type MatchResultDocument } from './schemas/match-result.schema.js';
import { TournamentMatch, type TournamentMatchDocument } from '../tournaments/schemas/tournament.schema.js';
import { User, type UserDocument } from '../users/schemas/user.schema.js';
import { MatchesService } from '../matches/matches.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { AuditService } from '../audit/audit.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { UploadsService } from '../uploads/uploads.module.js';
import { paginate } from '../../common/utils/pagination.js';
import { DomainEvents } from '../../common/events/domain-events.js';
import type { JwtUser } from '../../common/decorators/auth.decorators.js';
import type { ResolveDisputeDto, SubmitResultDto } from './dto/result.dto.js';

const OPEN_FOR_SUBMISSION = [MatchStatus.AWAITING_RESULT, MatchStatus.REJECTED, MatchStatus.SCHEDULED];

@Injectable()
export class ResultsService {
  private readonly logger = new Logger(ResultsService.name);

  constructor(
    @InjectModel(Match.name) private readonly matchesModel: Model<MatchDocument>,
    @InjectModel(MatchResult.name) private readonly results: Model<MatchResultDocument>,
    @InjectModel(MatchEvidence.name) private readonly evidence: Model<MatchEvidenceDocument>,
    @InjectModel(TournamentMatch.name) private readonly tMatches: Model<TournamentMatchDocument>,
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    private readonly matches: MatchesService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly uploads: UploadsService,
    private readonly events: DomainEvents,
  ) {}

  private async loadMatch(id: string | Types.ObjectId) {
    const m = await this.matchesModel.findById(id);
    if (!m) throw new NotFoundException('Match not found');
    return m;
  }

  private async validateScore(match: MatchDocument, dto: { scoreA: number; scoreB: number; penaltyWinnerSide?: number | null }) {
    if (match.sides.some((s) => s.users.length === 0)) throw new BadRequestException('Both sides must be set before a result can be recorded');
    if (dto.scoreA === dto.scoreB && match.tournamentMatch) {
      const tm = await this.tMatches.findById(match.tournamentMatch).select('stage').lean();
      if (tm?.stage === 'knockout' && (dto.penaltyWinnerSide !== 0 && dto.penaltyWinnerSide !== 1)) {
        throw new BadRequestException('Knockout matches cannot end in a draw: select the penalty shoot-out winner');
      }
    }
    if (dto.scoreA !== dto.scoreB) dto.penaltyWinnerSide = null;
  }

  private sideUsers(match: MatchDocument, side: number) {
    return match.sides[side]?.users ?? [];
  }

  async submit(matchId: string, user: JwtUser, dto: SubmitResultDto) {
    const match = await this.loadMatch(matchId);
    const side = this.matches.sideOf(match, user.sub);
    if (side < 0) throw new ForbiddenException('Only players in this match can submit a result');
    if (!OPEN_FOR_SUBMISSION.includes(match.status as any)) {
      throw new ConflictException(`A result cannot be submitted while the match is ${match.status.replace('_', ' ')}`);
    }
    await this.validateScore(match, dto);

    let result: MatchResultDocument;
    try {
      result = await this.results.create({
        match: match._id, submittedBy: user.sub, submitterSide: side,
        scoreA: dto.scoreA, scoreB: dto.scoreB, penaltyWinnerSide: dto.penaltyWinnerSide ?? null, notes: dto.notes,
      });
    } catch (err: any) {
      if (err?.code === 11000) throw new ConflictException('A result is already awaiting confirmation for this match');
      throw err;
    }
    // Atomic transition guards against two players submitting at once.
    const moved = await this.matchesModel.updateOne(
      { _id: match._id, status: { $in: OPEN_FOR_SUBMISSION } },
      { $set: { status: MatchStatus.PENDING_CONFIRMATION, currentResult: result._id } },
    );
    if (!moved.modifiedCount) {
      await result.deleteOne();
      throw new ConflictException('Match state changed, please refresh');
    }
    if (match.tournamentMatch) await this.tMatches.updateOne({ _id: match.tournamentMatch }, { $set: { status: MatchStatus.PENDING_CONFIRMATION } });

    await this.notifications.notifyMany(this.sideUsers(match, 1 - side), {
      type: NotificationType.RESULT_SUBMITTED, actor: user.sub,
      title: `${user.username} submitted a result: ${dto.scoreA}-${dto.scoreB}`,
      body: 'Confirm it if it is correct, or dispute it with a reason.',
      link: `/app/matches/${match._id}`,
    });
    await this.events.emit('result.submitted', { matchId: String(match._id), resultId: String(result._id), userId: user.sub, scoreA: dto.scoreA, scoreB: dto.scoreB });
    return result.toObject();
  }

  private async openResult(resultId: string) {
    const r = await this.results.findById(resultId);
    if (!r) throw new NotFoundException('Result not found');
    return r;
  }

  async confirm(resultId: string, user: JwtUser) {
    const result = await this.openResult(resultId);
    const match = await this.loadMatch(result.match);
    const side = this.matches.sideOf(match, user.sub);
    if (side < 0) throw new ForbiddenException('Only players in this match can confirm');
    if (side === result.submitterSide) throw new ForbiddenException('The opposing side must confirm this result');
    const updated = await this.results.findOneAndUpdate(
      { _id: result._id, status: ResultStatus.PENDING_CONFIRMATION },
      { $set: { status: ResultStatus.CONFIRMED, respondedBy: user.sub, respondedAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!updated) throw new ConflictException('This result is no longer awaiting confirmation');
    await this.matches.finalize(match._id, updated, updated._id);
    await this.notifications.notifyMany(match.participants.filter((p) => String(p) !== user.sub), {
      type: NotificationType.RESULT_CONFIRMED, actor: user.sub,
      title: `Result confirmed: ${updated.scoreA}-${updated.scoreB}`, link: `/app/matches/${match._id}`,
    });
    return updated.toObject();
  }

  async dispute(resultId: string, user: JwtUser, reason: string) {
    const result = await this.openResult(resultId);
    const match = await this.loadMatch(result.match);
    const side = this.matches.sideOf(match, user.sub);
    if (side < 0) throw new ForbiddenException('Only players in this match can dispute');
    if (side === result.submitterSide) throw new ForbiddenException('You cannot dispute your own submission');
    const updated = await this.results.findOneAndUpdate(
      { _id: result._id, status: ResultStatus.PENDING_CONFIRMATION },
      { $set: { status: ResultStatus.DISPUTED, respondedBy: user.sub, respondedAt: new Date(), disputeReason: reason } },
      { returnDocument: 'after' },
    );
    if (!updated) throw new ConflictException('This result is no longer awaiting confirmation');
    await this.matchesModel.updateOne({ _id: match._id }, { $set: { status: MatchStatus.DISPUTED } });
    if (match.tournamentMatch) await this.tMatches.updateOne({ _id: match.tournamentMatch }, { $set: { status: MatchStatus.DISPUTED } });
    await this.notifications.notifyMany(match.participants.filter((p) => String(p) !== user.sub), {
      type: NotificationType.RESULT_DISPUTED, actor: user.sub,
      title: `${user.username} disputed the result`, body: reason, link: `/app/matches/${match._id}`,
    });
    await this.audit.log({ actor: user, action: 'result.disputed', targetType: 'match', targetId: match._id, metadata: { resultId, reason } });
    return updated.toObject();
  }

  /** Admin (disputes permission) or the tournament's organizer/managers settle a disputed or pending result. */
  async resolve(resultId: string, user: JwtUser, dto: ResolveDisputeDto) {
    const result = await this.openResult(resultId);
    const match = await this.loadMatch(result.match);
    if (!(await this.matches.canModerate(match, user))) throw new ForbiddenException('You cannot resolve this result');
    if (![ResultStatus.DISPUTED, ResultStatus.PENDING_CONFIRMATION].includes(result.status as any)) {
      throw new ConflictException('Only pending or disputed results can be resolved');
    }

    if (dto.action === 'reject') {
      const updated = await this.results.findOneAndUpdate(
        { _id: result._id, status: { $in: [ResultStatus.DISPUTED, ResultStatus.PENDING_CONFIRMATION] } },
        { $set: { status: ResultStatus.REJECTED, resolvedBy: user.sub, resolvedAt: new Date(), resolutionNote: dto.note } },
        { returnDocument: 'after' },
      );
      if (!updated) throw new ConflictException('Result already resolved');
      await this.matchesModel.updateOne({ _id: match._id }, { $set: { status: MatchStatus.REJECTED } });
      if (match.tournamentMatch) await this.tMatches.updateOne({ _id: match.tournamentMatch }, { $set: { status: MatchStatus.AWAITING_RESULT } });
      await this.notifications.notifyMany(match.participants, {
        type: NotificationType.RESULT_DISPUTED, title: 'Result rejected by moderator',
        body: dto.note ?? 'Please replay or resubmit the correct result.', link: `/app/matches/${match._id}`,
      });
      await this.audit.log({ actor: user, action: 'result.rejected', targetType: 'match', targetId: match._id, metadata: { resultId, note: dto.note }, severity: 'warning' });
      return updated.toObject();
    }

    const final = {
      scoreA: dto.scoreA ?? result.scoreA,
      scoreB: dto.scoreB ?? result.scoreB,
      penaltyWinnerSide: dto.penaltyWinnerSide ?? result.penaltyWinnerSide,
    };
    await this.validateScore(match, final);
    const updated = await this.results.findOneAndUpdate(
      { _id: result._id, status: { $in: [ResultStatus.DISPUTED, ResultStatus.PENDING_CONFIRMATION] } },
      { $set: { ...final, status: ResultStatus.CONFIRMED, resolvedBy: user.sub, resolvedAt: new Date(), resolutionNote: dto.note } },
      { returnDocument: 'after' },
    );
    if (!updated) throw new ConflictException('Result already resolved');
    await this.matches.finalize(match._id, final, updated._id);
    await this.notifications.notifyMany(match.participants, {
      type: NotificationType.RESULT_CONFIRMED, title: `Result confirmed by moderator: ${final.scoreA}-${final.scoreB}`,
      body: dto.note, link: `/app/matches/${match._id}`,
    });
    await this.audit.log({
      actor: user, action: 'result.resolved', targetType: 'match', targetId: match._id,
      metadata: { resultId, original: { a: result.scoreA, b: result.scoreB }, final, note: dto.note }, severity: 'warning',
    });
    return updated.toObject();
  }

  /** Organizer/admin records a verified result directly (e.g. walkover or observed match). */
  async recordVerified(matchId: string, user: JwtUser, dto: SubmitResultDto & { note?: string }) {
    const match = await this.loadMatch(matchId);
    if (!(await this.matches.canModerate(match, user))) throw new ForbiddenException('You cannot record results for this match');
    if (match.status === MatchStatus.CONFIRMED) throw new ConflictException('This match already has a confirmed result');
    await this.validateScore(match, dto);
    // Close any open submission first so the unique "one open result" index allows the new one.
    await this.results.updateMany(
      { match: match._id, status: { $in: [ResultStatus.PENDING_CONFIRMATION, ResultStatus.DISPUTED] } },
      { $set: { status: ResultStatus.REJECTED, resolvedBy: user.sub, resolvedAt: new Date(), resolutionNote: 'Superseded by verified result' } },
    );
    const result = await this.results.create({
      match: match._id, submittedBy: user.sub, submitterSide: -1,
      scoreA: dto.scoreA, scoreB: dto.scoreB, penaltyWinnerSide: dto.penaltyWinnerSide ?? null,
      notes: dto.notes, status: ResultStatus.CONFIRMED, resolvedBy: user.sub, resolvedAt: new Date(), resolutionNote: dto.note,
    });
    await this.matches.finalize(match._id, result, result._id);
    await this.notifications.notifyMany(match.participants, {
      type: NotificationType.RESULT_CONFIRMED, title: `Official result recorded: ${dto.scoreA}-${dto.scoreB}`, link: `/app/matches/${match._id}`,
    });
    await this.audit.log({ actor: user, action: 'result.recorded_verified', targetType: 'match', targetId: match._id, metadata: { scoreA: dto.scoreA, scoreB: dto.scoreB } });
    return result.toObject();
  }

  async addEvidence(matchId: string, user: JwtUser, file: Express.Multer.File | undefined, caption?: string, publicBase?: string) {
    const match = await this.loadMatch(matchId);
    const side = this.matches.sideOf(match, user.sub);
    if (side < 0 && !(await this.matches.canModerate(match, user))) throw new ForbiddenException('Only match players can upload evidence');
    if (match.status === MatchStatus.CONFIRMED) throw new ConflictException('Match is already confirmed');
    const count = await this.evidence.countDocuments({ match: match._id, uploadedBy: user.sub });
    if (count >= 6) throw new BadRequestException('Maximum 6 screenshots per player per match');
    const stored = await this.uploads.storeImage(file, 'evidence', user.sub, publicBase);
    const doc = await this.evidence.create({
      match: match._id, result: match.currentResult, uploadedBy: user.sub, url: stored.url, storageKey: stored.key, caption,
    });
    return doc.toObject();
  }

  /** Admin dispute queue. */
  listDisputes(q: { page: number; limit: number; status?: string }) {
    const filter = { status: q.status ?? ResultStatus.DISPUTED };
    return paginate(this.results, filter, q, {
      sort: { updatedAt: -1 },
      populate: [
        { path: 'submittedBy respondedBy', select: 'username' },
        { path: 'match', select: 'category matchType sides tournament status', populate: [{ path: 'sides.users', select: 'username' }, { path: 'tournament', select: 'name' }] },
      ],
    });
  }

  /** Results nobody responded to within the configured window are auto-confirmed. */
  @Cron(CronExpression.EVERY_10_MINUTES)
  async autoConfirmStale() {
    const s = await this.settings.get();
    const cutoff = new Date(Date.now() - (s.resultConfirmationHours ?? 24) * 3600_000);
    const stale = await this.results.find({ status: ResultStatus.PENDING_CONFIRMATION, createdAt: { $lt: cutoff } }).limit(100);
    for (const r of stale) {
      const updated = await this.results.findOneAndUpdate(
        { _id: r._id, status: ResultStatus.PENDING_CONFIRMATION },
        { $set: { status: ResultStatus.CONFIRMED, respondedAt: new Date(), resolutionNote: 'Auto-confirmed: no response within the confirmation window' } },
        { returnDocument: 'after' },
      );
      if (!updated) continue;
      await this.matches.finalize(r.match, updated, updated._id);
      await this.audit.log({ action: 'result.auto_confirmed', targetType: 'match', targetId: r.match, metadata: { resultId: String(r._id) } });
    }
    if (stale.length) this.logger.log(`Auto-confirmed ${stale.length} result(s)`);
  }

  async adminUsers() {
    return this.users.find({ role: { $in: [Role.ADMIN, Role.SUPER_ADMIN] } }).select('_id').lean();
  }
}
