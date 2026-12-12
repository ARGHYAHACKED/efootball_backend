import { BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import {
  MatchCategory, MatchStatus, MatchType, NotificationType, RegistrationStatus, TournamentFormat, TournamentStatus,
} from '@kickoff/shared';
import {
  Tournament, TournamentMatch, TournamentRound, type TournamentDocument, type TournamentMatchDocument, type TournamentRoundDocument,
} from './schemas/tournament.schema.js';
import { TournamentRegistration, type TournamentRegistrationDocument } from '../registrations/schemas/registration.schema.js';
import { Match, type MatchDocument } from '../matches/schemas/match.schema.js';
import { PlayerProfile, type PlayerProfileDocument } from '../profiles/schemas/player-profile.schema.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { AuditService } from '../audit/audit.service.js';
import { DomainEvents } from '../../common/events/domain-events.js';
import {
  computeStandings, distributeGroups, generateKnockout, groupLabel, knockoutRoundName, roundRobin, type StandingRow,
} from './bracket.js';
import type { JwtUser } from '../../common/decorators/auth.decorators.js';

type Reg = TournamentRegistration & { _id: Types.ObjectId };

/**
 * Bracket generation and progression. Winners advance when a linked match is
 * confirmed (via the `match.confirmed` domain event).
 */
@Injectable()
export class TournamentEngine {
  private readonly logger = new Logger(TournamentEngine.name);

  constructor(
    @InjectModel(Tournament.name) private readonly tournaments: Model<TournamentDocument>,
    @InjectModel(TournamentRound.name) private readonly rounds: Model<TournamentRoundDocument>,
    @InjectModel(TournamentMatch.name) private readonly tMatches: Model<TournamentMatchDocument>,
    @InjectModel(TournamentRegistration.name) private readonly regs: Model<TournamentRegistrationDocument>,
    @InjectModel(Match.name) private readonly matches: Model<MatchDocument>,
    @InjectModel(PlayerProfile.name) private readonly profiles: Model<PlayerProfileDocument>,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    events: DomainEvents,
  ) {
    events.on('match.confirmed', ({ matchId }) => this.onMatchConfirmed(matchId));
  }

  private regUsers(r: Pick<Reg, 'user' | 'partner'>) {
    return r.partner ? [r.user, r.partner] : [r.user];
  }

  /** Seed by ELO (team average for duos), then lock the bracket and start the tournament. */
  async start(tournamentId: string, actor: JwtUser) {
    const t = await this.tournaments.findOneAndUpdate(
      { _id: tournamentId, bracketGenerated: false, status: { $in: [TournamentStatus.REGISTRATION_CLOSED, TournamentStatus.REGISTRATION_OPEN, TournamentStatus.UPCOMING] } },
      { $set: { bracketGenerated: true } },
      { returnDocument: 'after' },
    );
    if (!t) throw new ConflictException('Bracket already generated or tournament not in a startable state');
    try {
      const regs = (await this.regs.find({ tournament: t._id, status: RegistrationStatus.CONFIRMED }).lean()) as Reg[];
      if (regs.length < 2) throw new BadRequestException('At least 2 confirmed participants are needed to start');

      const elos = await this.profiles.find({ user: { $in: regs.flatMap((r) => this.regUsers(r)) } }).select('user elo').lean();
      const eloOf = new Map(elos.map((p) => [String(p.user), p.elo]));
      const teamElo = (r: Reg) => {
        const us = this.regUsers(r);
        return us.reduce((s, u) => s + (eloOf.get(String(u)) ?? 1000), 0) / us.length;
      };
      const seeded = [...regs].sort((a, b) => teamElo(b) - teamElo(a));
      await Promise.all(seeded.map((r, i) => this.regs.updateOne({ _id: r._id }, { $set: { seed: i + 1 } })));
      const ids = seeded.map((r) => String(r._id));

      if (t.format === TournamentFormat.LEAGUE) {
        await this.createRoundRobin(t, ids, 'league');
      } else if (t.format === TournamentFormat.GROUP_KNOCKOUT) {
        const groups = distributeGroups(ids, t.groupSize || 4);
        for (let g = 0; g < groups.length; g++) {
          await Promise.all(groups[g].map((id) => this.regs.updateOne({ _id: id }, { $set: { group: groupLabel(g) } })));
          await this.createRoundRobin(t, groups[g], 'group', groupLabel(g));
        }
      } else {
        await this.createKnockout(t, ids);
      }

      t.status = TournamentStatus.ONGOING;
      t.currentRound = 1;
      await t.save();
      await this.profiles.updateMany({ user: { $in: regs.flatMap((r) => this.regUsers(r)) } }, { $inc: { tournamentsPlayed: 1 } });
      await this.notifications.notifyMany(regs.flatMap((r) => this.regUsers(r)), {
        type: NotificationType.MATCH_SCHEDULED, title: `${t.name} has started!`,
        body: 'Your fixtures are ready. Check the bracket for your first match.', link: `/app/tournaments/${t._id}`, email: true,
      });
      await this.audit.log({ actor, action: 'tournament.started', targetType: 'tournament', targetId: t._id, metadata: { participants: regs.length } });
      return { ok: true, participants: regs.length };
    } catch (err) {
      // roll back the lock and any partial fixtures
      await Promise.all([
        this.tMatches.deleteMany({ tournament: t._id }),
        this.rounds.deleteMany({ tournament: t._id }),
        this.matches.deleteMany({ tournament: t._id }),
        this.tournaments.updateOne({ _id: t._id }, { $set: { bracketGenerated: false } }),
      ]);
      throw err;
    }
  }

  private async createKnockout(t: TournamentDocument, entrantIds: string[], startRoundNumber = 1) {
    const { rounds: total, slots } = generateKnockout(entrantIds);
    const roundDocs = new Map<number, TournamentRoundDocument>();
    for (let r = 1; r <= total; r++) {
      roundDocs.set(r, await this.rounds.create({
        tournament: t._id, stage: 'knockout', number: startRoundNumber + r - 1, name: knockoutRoundName(r, total),
        status: r === 1 ? 'active' : 'pending',
      }));
    }
    // Create from the final backwards so nextMatch ids exist.
    const created = new Map<string, TournamentMatchDocument>();
    for (const s of [...slots].sort((a, b) => b.round - a.round)) {
      const next = s.nextPosition != null ? created.get(`${s.round + 1}:${s.nextPosition}`) : undefined;
      const doc = await this.tMatches.create({
        tournament: t._id, round: roundDocs.get(s.round)!._id, stage: 'knockout', roundNumber: startRoundNumber + s.round - 1,
        position: s.position, sideA: s.sideA, sideB: s.sideB, isBye: s.isBye,
        nextMatch: next?._id ?? null, nextSlot: s.nextSlot,
      });
      created.set(`${s.round}:${s.position}`, doc);
    }
    // First round: create real matches; resolve byes by advancing the lone entrant.
    for (const s of slots.filter((x) => x.round === 1)) {
      const tm = created.get(`1:${s.position}`)!;
      if (s.isBye) {
        const winner = s.sideA ?? s.sideB;
        tm.status = MatchStatus.CONFIRMED;
        tm.winner = winner ? new Types.ObjectId(winner) : null;
        await tm.save();
        if (winner) await this.advance(tm, winner);
      } else {
        await this.ensureMatch(t, tm);
      }
    }
  }

  private async createRoundRobin(t: TournamentDocument, entrantIds: string[], stage: 'league' | 'group', group?: string) {
    const fixtures = roundRobin(entrantIds);
    for (let r = 0; r < fixtures.length; r++) {
      const round = await this.rounds.create({
        tournament: t._id, stage, number: r + 1, group, name: group ? `Group ${group} · Matchday ${r + 1}` : `Matchday ${r + 1}`,
        status: 'active',
      });
      for (let p = 0; p < fixtures[r].length; p++) {
        const [a, b] = fixtures[r][p];
        const tm = await this.tMatches.create({
          tournament: t._id, round: round._id, stage, roundNumber: r + 1, position: p, group, sideA: a, sideB: b,
        });
        await this.ensureMatch(t, tm);
      }
    }
  }

  /** Create the playable `matches` record once both sides are known. Idempotent. */
  private async ensureMatch(t: Pick<Tournament, 'format' | 'platform'> & { _id: Types.ObjectId }, tm: TournamentMatchDocument) {
    if (tm.match || !tm.sideA || !tm.sideB) return;
    const [a, b] = (await this.regs.find({ _id: { $in: [tm.sideA, tm.sideB] } }).lean()) as Reg[];
    const regA = String(a._id) === String(tm.sideA) ? a : b;
    const regB = regA === a ? b : a;
    const usersA = this.regUsers(regA);
    const usersB = this.regUsers(regB);
    try {
      const match = await this.matches.create({
        category: MatchCategory.TOURNAMENT,
        matchType: t.format === TournamentFormat.DUO_KNOCKOUT ? MatchType.TWO_V_TWO : MatchType.RANKED,
        platform: t.platform,
        tournament: t._id,
        tournamentMatch: tm._id,
        sides: [{ users: usersA, registration: regA._id }, { users: usersB, registration: regB._id }],
        participants: [...usersA, ...usersB],
        status: MatchStatus.AWAITING_RESULT,
        scheduledAt: tm.scheduledAt,
      });
      tm.match = match._id;
      tm.status = MatchStatus.AWAITING_RESULT;
      await tm.save();
    } catch (err: any) {
      if (err?.code !== 11000) throw err; // unique tournamentMatch index: already created concurrently
    }
  }

  private async advance(tm: TournamentMatchDocument, winnerRegId: string) {
    if (!tm.nextMatch) return;
    const field = tm.nextSlot === 0 ? 'sideA' : 'sideB';
    const next = await this.tMatches.findByIdAndUpdate(tm.nextMatch, { $set: { [field]: new Types.ObjectId(winnerRegId) } }, { returnDocument: 'after' });
    if (!next) return;
    const t = await this.tournaments.findById(tm.tournament).select('format platform').lean();
    if (t) await this.ensureMatch(t as any, next);
  }

  async onMatchConfirmed(matchId: string) {
    const match = await this.matches.findById(matchId).lean();
    if (!match?.tournamentMatch) return;
    const tm = await this.tMatches.findById(match.tournamentMatch);
    if (!tm || tm.status === MatchStatus.CONFIRMED) return;
    const scoreA = match.sides[0].score ?? 0;
    const scoreB = match.sides[1].score ?? 0;
    const winnerSide = match.winnerSide;
    tm.scoreA = scoreA;
    tm.scoreB = scoreB;
    tm.status = MatchStatus.CONFIRMED;
    tm.winner = winnerSide === 0 ? tm.sideA : winnerSide === 1 ? tm.sideB : null;
    await tm.save();

    const t = await this.tournaments.findById(tm.tournament);
    if (!t || t.status !== TournamentStatus.ONGOING) return;

    if (tm.stage === 'knockout') {
      const loser = winnerSide === 0 ? tm.sideB : tm.sideA;
      if (loser) await this.regs.updateOne({ _id: loser }, { $set: { eliminated: true } });
      if (tm.winner) {
        if (tm.nextMatch) {
          await this.advance(tm, String(tm.winner));
          await this.markRoundProgress(t, tm);
        } else {
          await this.completeKnockout(t, tm);
        }
      }
      return;
    }

    // League / group stage: check whether the stage is finished.
    const pending = await this.tMatches.countDocuments({ tournament: t._id, stage: tm.stage, status: { $ne: MatchStatus.CONFIRMED } });
    if (pending > 0) return;
    if (tm.stage === 'league') await this.completeLeague(t);
    else await this.startKnockoutFromGroups(t);
  }

  private async markRoundProgress(t: TournamentDocument, tm: TournamentMatchDocument) {
    const remaining = await this.tMatches.countDocuments({ round: tm.round, status: { $ne: MatchStatus.CONFIRMED } });
    if (remaining > 0) return;
    await this.rounds.updateOne({ _id: tm.round }, { $set: { status: 'completed' } });
    const nextRound = await this.rounds.findOneAndUpdate(
      { tournament: t._id, stage: 'knockout', number: tm.roundNumber + 1 },
      { $set: { status: 'active' } },
      { returnDocument: 'after' },
    );
    if (!nextRound) return;
    t.currentRound = nextRound.number;
    await t.save();
    const regIds = await this.tMatches.find({ round: nextRound._id }).distinct('sideA').then(async (a) => [...a, ...(await this.tMatches.find({ round: nextRound._id }).distinct('sideB'))]);
    const regs = (await this.regs.find({ _id: { $in: regIds.filter(Boolean) } }).lean()) as Reg[];
    await this.notifications.notifyMany(regs.flatMap((r) => this.regUsers(r)), {
      type: NotificationType.ROUND_ADVANCED, title: `${t.name}: ${nextRound.name} is set`,
      body: 'You advanced! Check your next opponent.', link: `/app/tournaments/${t._id}`,
    });
  }

  /** Group stage table for every group, keyed by group label. */
  async groupStandings(tournamentId: Types.ObjectId | string, stage: 'group' | 'league') {
    const tms = await this.tMatches.find({ tournament: tournamentId, stage }).lean();
    const byGroup = new Map<string, typeof tms>();
    for (const m of tms) {
      const key = m.group ?? 'League';
      byGroup.set(key, [...(byGroup.get(key) ?? []), m]);
    }
    const out: Record<string, StandingRow[]> = {};
    for (const [g, list] of byGroup) {
      const entrants = [...new Set(list.flatMap((m) => [String(m.sideA), String(m.sideB)]))];
      const results = list
        .filter((m) => m.status === MatchStatus.CONFIRMED)
        .map((m) => ({ a: String(m.sideA), b: String(m.sideB), scoreA: m.scoreA ?? 0, scoreB: m.scoreB ?? 0 }));
      out[g] = computeStandings(entrants, results);
    }
    return out;
  }

  private async startKnockoutFromGroups(t: TournamentDocument) {
    const tables = await this.groupStandings(t._id, 'group');
    const advance = t.advancePerGroup || 2;
    const labels = Object.keys(tables).sort();
    // Cross-seed: group winners first (A1, B1, ...), then runners-up, so same-group teams meet late.
    const qualifiers: string[] = [];
    for (let place = 0; place < advance; place++) {
      for (const g of labels) if (tables[g][place]) qualifiers.push(tables[g][place].id);
    }
    const eliminated = labels.flatMap((g) => tables[g].slice(advance).map((r) => r.id));
    await this.regs.updateMany({ _id: { $in: eliminated } }, { $set: { eliminated: true } });
    const roundsSoFar = await this.rounds.countDocuments({ tournament: t._id, stage: 'group', group: labels[0] });
    await this.createKnockout(t, qualifiers, roundsSoFar + 1);
    const qRegs = (await this.regs.find({ _id: { $in: qualifiers } }).lean()) as Reg[];
    await this.notifications.notifyMany(qRegs.flatMap((r) => this.regUsers(r)), {
      type: NotificationType.ROUND_ADVANCED, title: `${t.name}: you qualified for the knockout stage!`,
      link: `/app/tournaments/${t._id}`,
    });
  }

  private async completeKnockout(t: TournamentDocument, final: TournamentMatchDocument) {
    const champion = String(final.winner);
    const runnerUp = String(final.winner) === String(final.sideA) ? String(final.sideB) : String(final.sideA);
    const standings: { registration: string; placement: number; label: string }[] = [
      { registration: champion, placement: 1, label: 'Champion' },
      { registration: runnerUp, placement: 2, label: 'Runner-up' },
    ];
    // Semi-final losers share 3rd.
    if (final.roundNumber > 1) {
      const semis = await this.tMatches.find({ tournament: t._id, stage: 'knockout', nextMatch: final._id }).lean();
      for (const s of semis) {
        const loser = String(s.winner) === String(s.sideA) ? s.sideB : s.sideA;
        if (loser && !s.isBye) standings.push({ registration: String(loser), placement: 3, label: 'Semi-finalist' });
      }
    }
    await this.complete(t, standings);
  }

  private async completeLeague(t: TournamentDocument) {
    const tables = await this.groupStandings(t._id, 'league');
    const table = tables.League ?? Object.values(tables)[0] ?? [];
    await this.complete(t, table.map((row, i) => ({
      registration: row.id, placement: i + 1, label: i === 0 ? 'Champion' : i === 1 ? 'Runner-up' : i === 2 ? 'Third place' : `${i + 1}th`,
    })));
  }

  private async complete(t: TournamentDocument, standings: { registration: string; placement: number; label: string }[]) {
    t.status = TournamentStatus.COMPLETED;
    t.completedAt = new Date();
    t.winner = new Types.ObjectId(standings[0].registration);
    t.finalStandings = standings.map((s) => ({ ...s, registration: new Types.ObjectId(s.registration) }));
    await t.save();
    await this.rounds.updateMany({ tournament: t._id }, { $set: { status: 'completed' } });

    const regs = (await this.regs.find({ tournament: t._id, status: RegistrationStatus.CONFIRMED }).lean()) as Reg[];
    const byId = new Map(regs.map((r) => [String(r._id), r]));
    for (const s of standings) {
      await this.regs.updateOne({ _id: s.registration }, { $set: { finalPlacement: s.placement } });
      const reg = byId.get(s.registration);
      if (!reg || s.placement > 3) continue;
      const users = this.regUsers(reg);
      await this.profiles.updateMany(
        { user: { $in: users } },
        {
          $push: { achievements: { title: `${s.label} · ${t.name}`, tournament: t._id, placement: s.placement, verified: true, awardedAt: new Date() } },
          ...(s.placement === 1 ? { $inc: { tournamentsWon: 1 } } : {}),
        },
      );
    }
    const champ = byId.get(standings[0].registration);
    await this.notifications.notifyMany(regs.flatMap((r) => this.regUsers(r)), {
      type: NotificationType.TOURNAMENT_WINNER, title: `${t.name} is complete`,
      body: `Champion: ${champ?.displayName ?? 'TBD'}`, link: `/app/tournaments/${t._id}`, email: true,
    });
    if (champ) {
      await this.notifications.notifyMany(this.regUsers(champ), {
        type: NotificationType.TOURNAMENT_WINNER, title: `🏆 You won ${t.name}!`, link: `/app/tournaments/${t._id}`,
      });
    }
    await this.audit.log({ action: 'tournament.completed', targetType: 'tournament', targetId: t._id, metadata: { winner: standings[0].registration } });
  }

  async bracket(tournamentId: string) {
    const [rounds, tms] = await Promise.all([
      this.rounds.find({ tournament: tournamentId }).sort({ stage: 1, group: 1, number: 1 }).lean(),
      this.tMatches
        .find({ tournament: tournamentId })
        .sort({ roundNumber: 1, position: 1 })
        .populate('sideA sideB winner', 'displayName user partner seed group')
        .lean(),
    ]);
    const t = await this.tournaments.findById(tournamentId).select('format').lean();
    const standings =
      t?.format === TournamentFormat.LEAGUE ? await this.groupStandings(tournamentId, 'league')
        : t?.format === TournamentFormat.GROUP_KNOCKOUT ? await this.groupStandings(tournamentId, 'group')
          : undefined;
    if (standings) {
      const regs = await this.regs.find({ tournament: tournamentId }).select('displayName').lean();
      const name = new Map(regs.map((r) => [String(r._id), r.displayName]));
      for (const g of Object.keys(standings)) standings[g] = standings[g].map((r) => ({ ...r, displayName: name.get(r.id) })) as any;
    }
    return { rounds, matches: tms, standings };
  }
}
