import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Connection, Model } from 'mongoose';
import { AdminPermission, MatchCategory, MatchStatus, ROLE_RANK, Role } from '@kickoff/shared';
import { Match, type MatchDocument } from './schemas/match.schema.js';
import { MatchEvidence, MatchResult, type MatchEvidenceDocument, type MatchResultDocument } from '../results/schemas/match-result.schema.js';
import { PlayerProfile, type PlayerProfileDocument } from '../profiles/schemas/player-profile.schema.js';
import { Tournament, type TournamentDocument } from '../tournaments/schemas/tournament.schema.js';
import { SettingsService } from '../settings/settings.service.js';
import { DomainEvents } from '../../common/events/domain-events.js';
import { applyElo } from '../leaderboard/elo.js';
import { paginate } from '../../common/utils/pagination.js';
import type { JwtUser } from '../../common/decorators/auth.decorators.js';

export interface FinalScore {
  scoreA: number;
  scoreB: number;
  penaltyWinnerSide?: number | null;
}

@Injectable()
export class MatchesService {
  private readonly logger = new Logger(MatchesService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Match.name) private readonly matches: Model<MatchDocument>,
    @InjectModel(MatchResult.name) private readonly results: Model<MatchResultDocument>,
    @InjectModel(MatchEvidence.name) private readonly evidence: Model<MatchEvidenceDocument>,
    @InjectModel(PlayerProfile.name) private readonly profiles: Model<PlayerProfileDocument>,
    @InjectModel(Tournament.name) private readonly tournaments: Model<TournamentDocument>,
    private readonly settings: SettingsService,
    private readonly events: DomainEvents,
  ) {}

  sideOf(match: Pick<Match, 'sides'>, userId: string): number {
    return match.sides.findIndex((s) => s.users.some((u: any) => String(u?._id ?? u) === userId));
  }

  /** Organizer/manager of the match's tournament, or an admin with dispute permission. */
  async canModerate(match: Pick<Match, 'tournament'>, user: JwtUser): Promise<boolean> {
    if (user.role === Role.SUPER_ADMIN) return true;
    if (user.role === Role.ADMIN && user.permissions.includes(AdminPermission.DISPUTES)) return true;
    if (match.tournament && ROLE_RANK[user.role] >= ROLE_RANK[Role.ORGANIZER]) {
      const tid = (match.tournament as any)?._id ?? match.tournament;
      const t = await this.tournaments.findById(tid).select('organizer managers').lean();
      if (t && (String(t.organizer) === user.sub || t.managers.some((m) => String(m) === user.sub))) return true;
    }
    return false;
  }

  async getForUser(id: string, user: JwtUser) {
    const match = await this.matches
      .findById(id)
      .populate('sides.users', 'username')
      .populate('tournament', 'name slug organizer')
      .populate('room', 'title visibility')
      .lean();
    if (!match) throw new NotFoundException('Match not found');
    const side = this.sideOf(match as any, user.sub);
    const moderator = await this.canModerate(match as any, user);
    const isAdmin = ROLE_RANK[user.role] >= ROLE_RANK[Role.ADMIN];
    if (side < 0 && !moderator && !isAdmin) throw new ForbiddenException('You are not part of this match');

    const [results, evidence, profiles] = await Promise.all([
      this.results.find({ match: match._id }).sort({ createdAt: -1 }).populate('submittedBy respondedBy resolvedBy', 'username').lean(),
      this.evidence.find({ match: match._id }).sort({ createdAt: -1 }).populate('uploadedBy', 'username').lean(),
      this.profiles.find({ user: { $in: match.participants } }).select('user avatarUrl elo efootballId').lean(),
    ]);
    return {
      ...match,
      results,
      evidence,
      profiles,
      viewer: { side, canModerate: moderator || isAdmin, isParticipant: side >= 0 },
    };
  }

  listMine(userId: string, q: { page: number; limit: number; status?: string; category?: string }) {
    const filter: Record<string, unknown> = { participants: new Types.ObjectId(userId) };
    if (q.status) filter.status = q.status;
    if (q.category) filter.category = q.category;
    return paginate(this.matches, filter, q, {
      populate: [{ path: 'sides.users', select: 'username' }, { path: 'tournament', select: 'name slug' }, { path: 'room', select: 'title' }],
    });
  }

  /** Staff view of every match on the platform. */
  listAll(q: { page: number; limit: number; status?: string; category?: string }) {
    const filter: Record<string, unknown> = {};
    if (q.status) filter.status = q.status;
    if (q.category) filter.category = q.category;
    return paginate(this.matches, filter, q, {
      populate: [{ path: 'sides.users', select: 'username' }, { path: 'tournament', select: 'name slug' }, { path: 'room', select: 'title' }],
    });
  }

  /**
   * Make a result final: write scores, winner, player stats and (for competitive
   * and tournament matches) ELO. Idempotent via the `statsApplied` flag and run
   * in a transaction so stats are never half-applied.
   */
  async finalize(matchId: string | Types.ObjectId, score: FinalScore, resultId?: Types.ObjectId): Promise<void> {
    const s = await this.settings.get();
    const k = s.eloKFactor ?? 32;
    const session = await this.connection.startSession();
    let applied = false;
    try {
      await session.withTransaction(async () => {
        const match = await this.matches.findOneAndUpdate(
          { _id: matchId, statsApplied: false },
          { $set: { statsApplied: true } },
          { returnDocument: 'after', session },
        );
        if (!match) return; // already finalized
        applied = true;

        const { scoreA, scoreB } = score;
        let winnerSide: number | null = scoreA > scoreB ? 0 : scoreB > scoreA ? 1 : null;
        if (winnerSide === null && score.penaltyWinnerSide != null) winnerSide = score.penaltyWinnerSide;
        match.sides[0].score = scoreA;
        match.sides[1].score = scoreB;
        match.winnerSide = winnerSide;
        match.status = MatchStatus.CONFIRMED;
        match.confirmedAt = new Date();
        if (resultId) match.currentResult = resultId;

        const competitive = match.category !== MatchCategory.CASUAL;
        const bucket = competitive ? 'competitive' : 'casual';
        const allUsers = match.sides.flatMap((side) => side.users);
        const profiles = await this.profiles.find({ user: { $in: allUsers } }).session(session);
        const byUser = new Map(profiles.map((p) => [String(p.user), p]));

        // Team ratings (average) for ELO; regulation-time draws count as draws for ELO even if penalties decided progression.
        const avg = (i: number) => {
          const list = match.sides[i].users.map((u) => byUser.get(String(u))?.elo ?? 1000);
          return list.reduce((a, b) => a + b, 0) / list.length;
        };
        const eloScore: 0 | 0.5 | 1 = scoreA > scoreB ? 1 : scoreA < scoreB ? 0 : 0.5;
        const [newA, newB] = competitive ? applyElo(avg(0), avg(1), eloScore, k) : [0, 0];
        const deltas = competitive ? [Math.round(newA - avg(0)), Math.round(newB - avg(1))] : [0, 0];

        match.eloChanges = [];
        match.sides.forEach((side, i) => {
          const gf = i === 0 ? scoreA : scoreB;
          const ga = i === 0 ? scoreB : scoreA;
          const outcome = gf > ga ? 'wins' : gf < ga ? 'losses' : 'draws';
          for (const u of side.users) {
            const p = byUser.get(String(u));
            if (!p) continue;
            const rec = p[bucket];
            rec.played += 1;
            rec[outcome] += 1;
            rec.goalsFor += gf;
            rec.goalsAgainst += ga;
            if (competitive) {
              const before = p.elo;
              p.elo = Math.max(100, p.elo + deltas[i]);
              p.peakElo = Math.max(p.peakElo, p.elo);
              match.eloChanges.push({ user: u, before, after: p.elo } as any);
              p.currentStreak = outcome === 'wins' ? p.currentStreak + 1 : 0;
              p.bestStreak = Math.max(p.bestStreak, p.currentStreak);
            }
            p.markModified(bucket);
          }
        });
        await Promise.all(profiles.map((p) => p.save({ session })));
        await match.save({ session });
      });
    } finally {
      await session.endSession();
    }
    if (applied) await this.events.emit('match.confirmed', { matchId: String(matchId) });
  }
}
