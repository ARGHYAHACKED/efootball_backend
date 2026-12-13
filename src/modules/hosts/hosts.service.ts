import {
  BadRequestException, ConflictException, Injectable, Logger, NotFoundException, type OnApplicationBootstrap,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import {
  AccountStatus, GamingPlatform, HOST_ACCOUNT_COUNT, MatchStatus, MatchType, NotificationType, Role, RoomStatus, RoomVisibility, SocketEvent,
} from '@kickoff/shared';
import { HostAccount, HostActivity, HostJoinEvent, type HostAccountDocument, type HostActivityDocument, type HostJoinEventDocument } from './schemas/host.schemas.js';
import { User, type UserDocument } from '../users/schemas/user.schema.js';
import { Room, type RoomDocument } from '../rooms/schemas/room.schema.js';
import { Match, type MatchDocument } from '../matches/schemas/match.schema.js';
import { MatchResult, type MatchResultDocument } from '../results/schemas/match-result.schema.js';
import { PlayerProfile, type PlayerProfileDocument } from '../profiles/schemas/player-profile.schema.js';
import { Notification, type NotificationDocument } from '../notifications/schemas/notification.schema.js';
import { RoomsService } from '../rooms/rooms.service.js';
import { ResultsService } from '../results/results.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { RealtimeGateway } from '../notifications/realtime.gateway.js';
import { AuditService } from '../audit/audit.service.js';
import { DomainEvents } from '../../common/events/domain-events.js';
import { escapeRegex, paginate } from '../../common/utils/pagination.js';
import type { JwtUser } from '../../common/decorators/auth.decorators.js';
import { HostShiftService } from './host-shift.service.js';
import { computeShift, groupForNumber, HOST_USERNAME_REGEX, hostCode, hostEmail, hostUsername, nextShiftStart } from './host-utils.js';
import type {
  HostListQuery, HostPageQuery, HostProfileDto, HostRoomUpdateDto, HostSettingsDto, HostStatusDto,
} from './dto/host.dto.js';

type Ref = string | Types.ObjectId;
const ACTIVE_ROOM = [RoomStatus.OPEN, RoomStatus.FULL, RoomStatus.IN_PROGRESS];
const DEFAULT_DESCRIPTION =
  'Official KickOff Arena room run by the platform team. Join, meet us in eFootball with the room ID shown after you join, and play a casual friendly (no ELO change).';

/** Where links in host emails point: SUPERADMIN_URL, else a FRONTEND_URL entry that looks like the console, else the first. */
function consoleUrl() {
  if (process.env.SUPERADMIN_URL) return process.env.SUPERADMIN_URL.trim().replace(/\/$/, '');
  const origins = (process.env.FRONTEND_URL ?? 'http://localhost:3001').split(',').map((o) => o.trim().replace(/\/$/, ''));
  return origins.find((o) => /super-?admin/i.test(o)) ?? origins[0];
}

const ist = (d: Date) => d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/**
 * The 48 platform host accounts: creation, room operation on their behalf, the
 * join → notification pipeline and the automatic shift scheduler.
 *
 * Every action on a host's room goes through the normal RoomsService / ResultsService
 * as the host user, so room limits, expiry, chat authorization and the result
 * confirmation workflow are exactly the same as for any player.
 */
@Injectable()
export class HostsService implements OnApplicationBootstrap {
  private readonly logger = new Logger('HostAccounts');
  private superAdminCache: { at: number; ids: string[] } | null = null;

  constructor(
    @InjectModel(HostAccount.name) private readonly hosts: Model<HostAccountDocument>,
    @InjectModel(HostJoinEvent.name) private readonly joins: Model<HostJoinEventDocument>,
    @InjectModel(HostActivity.name) private readonly activities: Model<HostActivityDocument>,
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    @InjectModel(Room.name) private readonly rooms: Model<RoomDocument>,
    @InjectModel(Match.name) private readonly matches: Model<MatchDocument>,
    @InjectModel(MatchResult.name) private readonly results: Model<MatchResultDocument>,
    @InjectModel(PlayerProfile.name) private readonly profiles: Model<PlayerProfileDocument>,
    @InjectModel(Notification.name) private readonly notificationsModel: Model<NotificationDocument>,
    private readonly roomsService: RoomsService,
    private readonly resultsService: ResultsService,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeGateway,
    private readonly audit: AuditService,
    private readonly shift: HostShiftService,
    events: DomainEvents,
  ) {
    events.on('room.joined', (e) => this.onPlayerJoined(e.roomId, e.userId, e.username));
    events.on('room.match_started', (e) => this.onMatchStarted(e.roomId, e.matchId));
    events.on('room.closed', (e) => this.onRoomClosed(e.roomId, e.reason, e.byUserId));
    events.on('result.submitted', (e) => this.onResultSubmitted(e.matchId, e.userId, e.scoreA, e.scoreB));
    events.on('match.confirmed', (e) => this.onMatchConfirmed(e.matchId));
  }

  async onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    try {
      const r = await this.ensureAccounts();
      if (r.created) this.logger.log(`Created ${r.created} host accounts (${r.total} total)`);
      await this.shift.state();
    } catch (err) {
      this.logger.error(`Host accounts not initialised: ${(err as Error).message}`);
    }
  }

  // ---------------------------------------------------------------- setup

  /**
   * Idempotent: creates whichever of HOST-001 … HOST-048 are missing and leaves existing
   * ones untouched. Unique indexes on code, number and user make concurrent runs safe.
   */
  async ensureAccounts(actor?: JwtUser) {
    let created = 0;
    for (let n = 1; n <= HOST_ACCOUNT_COUNT; n++) {
      const code = hostCode(n);
      if (await this.hosts.exists({ code })) continue;
      const user = await this.ensureHostUser(n);
      try {
        const host = await this.hosts.create({
          code, number: n, user: user._id, group: groupForNumber(n), active: true,
          displayName: `KickOff Arena Host ${String(n).padStart(3, '0')}`,
          roomTemplate: { platform: GamingPlatform.CROSSPLAY, description: DEFAULT_DESCRIPTION },
        });
        created += 1;
        await this.activity(host._id, 'account.created', `${code} created`, { actor });
      } catch (err: any) {
        if (err?.code !== 11000) throw err; // created by a concurrent run
      }
    }
    if (actor) {
      await this.audit.log({ actor, action: 'host.accounts_initialized', targetType: 'host_account', metadata: { created } });
    }
    const total = await this.hosts.countDocuments();
    return { created, existing: total - created, total };
  }

  private async ensureHostUser(n: number) {
    const email = hostEmail(n);
    const found = await this.users.findOne({ email });
    if (found) {
      if (!found.isHost) {
        found.isHost = true;
        await found.save();
      }
      return found;
    }
    let username = hostUsername(n);
    const clash = await this.users.findOne({ usernameLower: username.toLowerCase() }).select('isHost').lean();
    if (clash && !clash.isHost) username = `OfficialHost${String(n).padStart(3, '0')}`;
    try {
      return await this.users.create({
        email, username, usernameLower: username.toLowerCase(), isHost: true, role: Role.PLAYER, status: AccountStatus.ACTIVE, emailVerified: false,
      });
    } catch (err: any) {
      if (err?.code === 11000) {
        const again = await this.users.findOne({ email });
        if (again) return again;
      }
      throw err;
    }
  }

  // ---------------------------------------------------------------- helpers

  private hostJwt(host: { user: any }, username: string): JwtUser {
    return { sub: String(host.user?._id ?? host.user), role: Role.PLAYER, permissions: [], username };
  }

  async byCode(code: string) {
    const host = await this.hosts.findOne({ code }).populate('user', 'username status statusReason createdAt lastLoginAt');
    if (!host || !host.user) throw new NotFoundException(`Host account ${code} not found`);
    return host;
  }

  private async asHost(code: string) {
    const host = await this.byCode(code);
    const u = host.user as unknown as { _id: Types.ObjectId; username: string };
    return { host, jwt: this.hostJwt(host, u.username) };
  }

  private activeRoom(hostId: Types.ObjectId | string) {
    return this.rooms.findOne({ hostAccount: hostId, status: { $in: ACTIVE_ROOM } }).sort({ createdAt: -1 });
  }

  private async hostRoom(hostId: Types.ObjectId, roomId: string) {
    const room = await this.rooms.findOne({ _id: roomId, hostAccount: hostId }).lean();
    if (!room) throw new NotFoundException('That room does not belong to this host account');
    return room;
  }

  private async activity(
    hostId: Types.ObjectId | string, type: string, message: string,
    extra: { actor?: JwtUser | null; room?: Ref; match?: Ref; player?: Ref; metadata?: Record<string, unknown> } = {},
  ) {
    await this.activities.create({
      host: hostId, type, message: message.slice(0, 300), actor: extra.actor?.sub, room: extra.room, match: extra.match, player: extra.player, metadata: extra.metadata,
    }).catch((err) => this.logger.error(`Activity not saved: ${(err as Error).message}`));
    await this.hosts.updateOne({ _id: hostId }, { $set: { lastActivityAt: new Date() } });
  }

  /** Audit + activity for anything a super admin does to a host account. */
  private async adminAction(actor: JwtUser, host: HostAccountDocument, action: string, message: string, metadata?: Record<string, unknown>, room?: Ref) {
    await this.audit.log({ actor, action: `host.${action}`, targetType: 'host_account', targetId: host._id, metadata: { code: host.code, ...metadata } });
    await this.activity(host._id, `admin.${action}`, message, { actor, metadata, room });
    await this.emitUpdate(host.code);
  }

  private async superAdminIds() {
    if (this.superAdminCache && Date.now() - this.superAdminCache.at < 60_000) return this.superAdminCache.ids;
    const ids = (await this.users.find({ role: Role.SUPER_ADMIN, status: AccountStatus.ACTIVE }).distinct('_id')).map(String);
    this.superAdminCache = { at: Date.now(), ids };
    return ids;
  }

  private async emitUpdate(code?: string) {
    for (const id of await this.superAdminIds()) this.realtime.emitToUser(id, SocketEvent.HOST_UPDATED, { code });
  }

  // ---------------------------------------------------------------- domain events

  async onPlayerJoined(roomId: string, playerId: string, username: string) {
    const room = await this.rooms.findById(roomId).select('hostAccount title owner').lean();
    if (!room?.hostAccount || String(room.owner) === playerId) return;
    const host = await this.hosts.findById(room.hostAccount);
    if (!host) return;
    const now = new Date();

    let event: HostJoinEventDocument;
    try {
      event = await this.joins.create({ host: host._id, room: room._id, player: playerId, playerUsername: username, joinedAt: now });
    } catch (err: any) {
      if (err?.code !== 11000) throw err;
      // Same player back in the same room: record it, but don't alert again.
      await this.joins.updateOne({ room: room._id, player: playerId }, { $set: { rejoinedAt: now } });
      await this.activity(host._id, 'player.rejoined', `${username} rejoined room "${room.title}"`, { room: room._id, player: playerId });
      await this.emitUpdate(host.code);
      return;
    }
    const before = await this.joins.countDocuments({ host: host._id, player: playerId });
    if (before === 1) await this.hosts.updateOne({ _id: host._id }, { $inc: { playersJoined: 1 } });
    await this.activity(host._id, 'player.joined', `${username} joined room "${room.title}"`, { room: room._id, player: playerId });

    const link = `/super-admin/bot-users/${host.code}`;
    const title = `New player joined ${host.code}`;
    const body =
      `${username} joined ${host.code}'s room "${room.title}".\n` +
      `Player: ${username} (${playerId})\nHost account: ${host.code}\nRoom ID: ${roomId}\nJoined: ${ist(now)} IST\n` +
      `Open the account dashboard to share the eFootball room details and start the match.`;
    const notes: Types.ObjectId[] = [];
    for (const adminId of await this.superAdminIds()) {
      const n = await this.notifications.notify({
        user: adminId, type: NotificationType.ROOM_JOIN, actor: playerId, title, body, link, email: true, emailLinkBase: consoleUrl(),
        data: { hostAccountId: String(host._id), hostCode: host.code, roomId, playerId, playerUsername: username, joinEventId: String(event._id) },
      });
      notes.push(n._id as Types.ObjectId);
    }
    if (notes.length) await this.joins.updateOne({ _id: event._id }, { $set: { notifications: notes } });
    const payload = { code: host.code, hostId: String(host._id), roomId, roomTitle: room.title, player: { id: playerId, username }, joinedAt: now };
    for (const id of await this.superAdminIds()) this.realtime.emitToUser(id, SocketEvent.HOST_JOINED, payload);
    await this.emitUpdate(host.code);
  }

  private async onMatchStarted(roomId: string, matchId: string) {
    const room = await this.rooms.findById(roomId).select('hostAccount title').lean();
    if (!room?.hostAccount) return;
    await this.hosts.updateOne({ _id: room.hostAccount }, { $inc: { matchesPlayed: 1 } });
    await this.joins.updateMany({ room: room._id }, { $set: { match: matchId } });
    await this.activity(room.hostAccount, 'match.started', `Match started in room "${room.title}"`, { room: room._id, match: matchId });
    const host = await this.hosts.findById(room.hostAccount).select('code').lean();
    await this.emitUpdate(host?.code);
  }

  private async onRoomClosed(roomId: string, reason: 'closed' | 'expired', byUserId?: string) {
    const room = await this.rooms.findById(roomId).select('hostAccount title owner').lean();
    if (!room?.hostAccount) return;
    // Closed through the host dashboard: already logged there with the admin as actor.
    if (reason === 'closed' && byUserId === String(room.owner)) return;
    const message = reason === 'expired' ? `Room "${room.title}" closed: nobody joined before the open time ended` : `Room "${room.title}" closed by staff`;
    await this.activity(room.hostAccount, reason === 'expired' ? 'room.expired' : 'room.closed', message, { room: room._id, metadata: { byUserId } });
    const host = await this.hosts.findById(room.hostAccount).select('code').lean();
    await this.emitUpdate(host?.code);
  }

  private async hostOfMatch(matchId: string) {
    const match = await this.matches.findById(matchId).select('room').lean();
    if (!match?.room) return null;
    const room = await this.rooms.findById(match.room).select('hostAccount owner title').lean();
    return room?.hostAccount ? room : null;
  }

  private async onResultSubmitted(matchId: string, userId: string, scoreA: number, scoreB: number) {
    const room = await this.hostOfMatch(matchId);
    if (!room) return;
    const who = userId === String(room.owner) ? 'Host' : ((await this.users.findById(userId).select('username').lean())?.username ?? 'Player');
    await this.activity(room.hostAccount!, 'result.submitted', `${who} submitted the score ${scoreA}-${scoreB}`, { room: room._id, match: matchId, player: userId === String(room.owner) ? undefined : userId });
    const host = await this.hosts.findById(room.hostAccount).select('code').lean();
    await this.emitUpdate(host?.code);
  }

  private async onMatchConfirmed(matchId: string) {
    const room = await this.hostOfMatch(matchId);
    if (!room) return;
    const m = await this.matches.findById(matchId).select('sides').lean();
    const score = m ? `${m.sides[0]?.score ?? '?'}-${m.sides[1]?.score ?? '?'}` : '';
    await this.activity(room.hostAccount!, 'result.confirmed', `Result confirmed ${score}`, { room: room._id, match: matchId });
    const host = await this.hosts.findById(room.hostAccount).select('code').lean();
    await this.emitUpdate(host?.code);
  }

  // ---------------------------------------------------------------- scheduler

  /** Every minute: record shift changes and keep a room open for each on-duty account. */
  @Cron(CronExpression.EVERY_MINUTE)
  async scheduledTick() {
    if (process.env.NODE_ENV === 'test') return;
    try {
      await this.tick();
    } catch (err) {
      this.logger.error(`Shift tick failed: ${(err as Error).message}`);
    }
  }

  async tick(now = new Date()) {
    const rotated = await this.shift.recordTick(now);
    const current = await this.shift.current(now);
    if (rotated) {
      const onDuty = await this.hosts.find({ group: rotated.group }).select('_id').lean();
      await Promise.all(onDuty.map((h) => this.activity(h._id, 'shift.started', `Group ${rotated.group} shift started`, { metadata: { startedAt: rotated.startedAt } })));
      await this.emitUpdate();
    }
    // Paused: nothing opens automatically. Shift changes never close rooms; empty ones expire on their own.
    if (current.paused) return { group: current.group, rotated: Boolean(rotated), opened: 0 };
    const due = await this.hosts.find({ group: current.group, active: true, autoOpenRoom: true }).populate('user', 'username status');
    let opened = 0;
    for (const host of due) {
      const r = await this.openRoomFor(host, null).catch((err) => {
        this.logger.warn(`${host.code}: room not opened (${(err as Error).message})`);
        return null;
      });
      if (r?.created) opened += 1;
    }
    return { group: current.group, rotated: Boolean(rotated), opened };
  }

  /**
   * Open a room for the host unless it already has an active one. A short lock on the host
   * document makes this safe against concurrent scheduler runs and button double-clicks.
   */
  private async openRoomFor(host: HostAccountDocument, actor: JwtUser | null) {
    if (!host.active) throw new ConflictException(`${host.code} is inactive. Activate it first.`);
    const existing = await this.activeRoom(host._id);
    if (existing) return { created: false, roomId: String(existing._id) };
    const now = new Date();
    const locked = await this.hosts.findOneAndUpdate(
      { _id: host._id, $or: [{ roomLockUntil: { $exists: false } }, { roomLockUntil: null }, { roomLockUntil: { $lt: now } }] },
      { $set: { roomLockUntil: new Date(now.getTime() + 60_000) } },
    );
    if (!locked) throw new ConflictException('A room is already being opened for this account');
    try {
      const again = await this.activeRoom(host._id);
      if (again) return { created: false, roomId: String(again._id) };
      const user = host.user as unknown as { _id: Types.ObjectId; username: string };
      const t = host.roomTemplate ?? ({} as HostAccount['roomTemplate']);
      const room = await this.roomsService.create(
        this.hostJwt(host, user.username),
        {
          title: (t.title || `Official room · ${host.code}`).slice(0, 80),
          matchType: MatchType.FRIENDLY,
          platform: t.platform || GamingPlatform.CROSSPLAY,
          visibility: RoomVisibility.PUBLIC,
          description: t.description ?? DEFAULT_DESCRIPTION,
          requirements: t.requirements || undefined,
        },
        { hostAccount: String(host._id) },
      );
      await this.hosts.updateOne({ _id: host._id }, { $set: { currentRoom: room._id }, $inc: { roomsOpened: 1 } });
      await this.activity(host._id, 'room.opened', `Room "${room.title}" opened${actor ? '' : ' automatically (shift)'}`, { actor, room: room._id });
      await this.emitUpdate(host.code);
      return { created: true, roomId: String(room._id) };
    } finally {
      await this.hosts.updateOne({ _id: host._id }, { $unset: { roomLockUntil: 1 } });
    }
  }

  // ---------------------------------------------------------------- shift admin

  async shiftInfo() {
    const current = await this.shift.current();
    const s = await this.shift.state();
    const groups = await Promise.all((['A', 'B', 'C'] as const).map(async (g) => ({
      group: g,
      accounts: await this.hosts.countDocuments({ group: g }),
      active: await this.hosts.countDocuments({ group: g, active: true }),
      nextStartAt: nextShiftStart(s, g),
    })));
    return { ...current, groups };
  }

  async controlShift(actor: JwtUser, action: 'pause' | 'resume' | 'start_group', group?: string) {
    let result;
    if (action === 'pause') result = await this.shift.pause(actor.sub);
    else if (action === 'resume') result = await this.shift.resume();
    else {
      if (!group) throw new BadRequestException('Choose a group to start');
      result = await this.shift.startGroup(group);
    }
    await this.audit.log({ actor, action: `host.shift_${action}`, targetType: 'host_shift', metadata: { group: result.group } });
    await this.emitUpdate();
    if (action !== 'pause') await this.tick(); // open rooms for the group now on duty right away
    return this.shiftInfo();
  }

  // ---------------------------------------------------------------- list + summary

  private async rowsWithRooms() {
    const [hosts, rooms, unread, current] = await Promise.all([
      this.hosts.find().sort({ number: 1 }).populate('user', 'username status').lean(),
      this.rooms.find({ hostAccount: { $ne: null }, status: { $in: ACTIVE_ROOM } }).select('hostAccount status participantCount capacity expiresAt title createdAt').lean(),
      this.notificationsModel.aggregate([
        { $match: { 'data.hostAccountId': { $exists: true }, read: false } },
        { $group: { _id: '$data.hostAccountId', n: { $sum: 1 } } },
      ]),
      this.shift.current(),
    ]);
    const roomByHost = new Map(rooms.map((r) => [String(r.hostAccount), r]));
    const unreadByHost = new Map(unread.map((u) => [String(u._id), u.n as number]));
    const rows = hosts.map((h: any) => {
      const room = roomByHost.get(String(h._id)) ?? null;
      const roomState = !room ? 'none' : room.status === RoomStatus.OPEN ? 'open' : 'occupied';
      return {
        _id: String(h._id), code: h.code, number: h.number, username: h.user?.username, displayName: h.displayName, avatarUrl: h.avatarUrl,
        active: h.active, accountStatus: h.user?.status ?? 'missing', group: h.group,
        onShift: h.group === current.group && !current.paused,
        autoOpenRoom: h.autoOpenRoom,
        room: room ? { _id: String(room._id), status: room.status, participantCount: room.participantCount, capacity: room.capacity, expiresAt: room.expiresAt, title: room.title } : null,
        roomState,
        waiting: h.active && !room,
        playersJoined: h.playersJoined, matchesPlayed: h.matchesPlayed, roomsOpened: h.roomsOpened,
        unreadNotifications: unreadByHost.get(String(h._id)) ?? 0,
        lastActivityAt: h.lastActivityAt ?? h.updatedAt,
      };
    });
    return { rows, current };
  }

  async list(q: HostListQuery) {
    const { rows } = await this.rowsWithRooms();
    let filtered = rows;
    switch (q.filter) {
      case 'active': filtered = rows.filter((r) => r.active); break;
      case 'inactive': filtered = rows.filter((r) => !r.active); break;
      case 'room_open': filtered = rows.filter((r) => r.roomState === 'open'); break;
      case 'room_occupied': filtered = rows.filter((r) => r.roomState === 'occupied'); break;
      case 'waiting': filtered = rows.filter((r) => r.waiting); break;
      case 'group_a': filtered = rows.filter((r) => r.group === 'A'); break;
      case 'group_b': filtered = rows.filter((r) => r.group === 'B'); break;
      case 'group_c': filtered = rows.filter((r) => r.group === 'C'); break;
    }
    if (q.search) {
      const rx = new RegExp(escapeRegex(q.search), 'i');
      filtered = filtered.filter((r) => rx.test(r.code) || rx.test(r.username ?? '') || rx.test(r.displayName) || (r.room && rx.test(r.room._id)));
    }
    const total = filtered.length;
    const items = filtered.slice((q.page - 1) * q.limit, q.page * q.limit);
    return { items, total, page: q.page, limit: q.limit, pages: Math.max(1, Math.ceil(total / q.limit)) };
  }

  async summary() {
    const { rows, current } = await this.rowsWithRooms();
    const distinctPlayers = await this.joins.distinct('player');
    return {
      total: rows.length,
      active: rows.filter((r) => r.active).length,
      inactive: rows.filter((r) => !r.active).length,
      activeRooms: rows.filter((r) => r.room).length,
      openRooms: rows.filter((r) => r.roomState === 'open').length,
      occupiedRooms: rows.filter((r) => r.roomState === 'occupied').length,
      waiting: rows.filter((r) => r.waiting).length,
      playersJoined: distinctPlayers.length,
      matches: rows.reduce((n, r) => n + (r.matchesPlayed ?? 0), 0),
      unreadNotifications: rows.reduce((n, r) => n + r.unreadNotifications, 0),
      shift: current,
    };
  }

  // ---------------------------------------------------------------- one account

  async detail(code: string) {
    const { host, jwt } = await this.asHost(code);
    const user = host.user as any;
    const [roomDoc, s, unread] = await Promise.all([
      this.activeRoom(host._id),
      this.shift.state(),
      this.notificationsModel.countDocuments({ 'data.hostAccountId': String(host._id), read: false }),
    ]);
    const shiftNow = computeShift(s);
    const room = roomDoc ? await this.roomsService.getForUser(String(roomDoc._id), jwt) : null;
    const lastRoom = !room && host.currentRoom ? await this.rooms.findById(host.currentRoom).select('title status createdAt closedAt').lean() : null;
    return {
      _id: String(host._id), code: host.code, number: host.number, group: host.group, active: host.active,
      displayName: host.displayName, avatarUrl: host.avatarUrl, bio: host.bio, notes: host.notes,
      autoOpenRoom: host.autoOpenRoom, roomTemplate: host.roomTemplate,
      user: { _id: String(user._id), username: user.username, status: user.status, statusReason: user.statusReason, createdAt: user.createdAt },
      createdAt: host.createdAt, updatedAt: host.updatedAt, lastActivityAt: host.lastActivityAt,
      counts: { roomsOpened: host.roomsOpened, playersJoined: host.playersJoined, matchesPlayed: host.matchesPlayed, unreadNotifications: unread },
      shift: {
        onShift: shiftNow.group === host.group && !shiftNow.paused,
        currentGroup: shiftNow.group, paused: shiftNow.paused,
        nextStartAt: nextShiftStart(s, host.group), currentEndsAt: shiftNow.endsAt,
      },
      room, lastRoom,
      classification: 'platform_host',
    };
  }

  async updateProfile(code: string, actor: JwtUser, dto: HostProfileDto) {
    const host = await this.byCode(code);
    const user = host.user as any;
    const changes: Record<string, unknown> = {};
    if (dto.username && dto.username !== user.username) {
      if (!HOST_USERNAME_REGEX.test(dto.username)) throw new BadRequestException('Host usernames must start with "OfficialHost_" (max 20 characters, letters, numbers, underscore)');
      const lower = dto.username.toLowerCase();
      if (await this.users.exists({ usernameLower: lower, _id: { $ne: user._id } })) throw new ConflictException('Username is taken');
      try {
        await this.users.updateOne({ _id: user._id }, { $set: { username: dto.username, usernameLower: lower } });
      } catch (err: any) {
        if (err?.code === 11000) throw new ConflictException('Username is taken');
        throw err;
      }
      changes.username = { from: user.username, to: dto.username };
    }
    for (const k of ['displayName', 'bio', 'avatarUrl', 'notes'] as const) {
      if (dto[k] !== undefined && dto[k] !== host[k]) {
        changes[k] = k === 'notes' ? 'updated' : dto[k];
        (host as any)[k] = dto[k] || (k === 'avatarUrl' ? undefined : dto[k]);
      }
    }
    if (!Object.keys(changes).length) return this.detail(code);
    await host.save();
    await this.adminAction(actor, host, 'profile_updated', `Profile updated (${Object.keys(changes).join(', ')})`, changes);
    return this.detail(code);
  }

  async setStatus(code: string, actor: JwtUser, dto: HostStatusDto) {
    const host = await this.byCode(code);
    if (host.active === dto.active) throw new ConflictException(`${code} is already ${dto.active ? 'active' : 'inactive'}`);
    host.active = dto.active;
    await host.save();
    const user = host.user as any;
    await this.users.updateOne(
      { _id: user._id },
      dto.active ? { $set: { status: AccountStatus.ACTIVE }, $unset: { statusReason: 1 } } : { $set: { status: AccountStatus.SUSPENDED, statusReason: dto.reason || 'Host account deactivated' } },
    );
    // Deactivating closes an empty waiting room; a room with a player or a match in progress is left to finish.
    let closedRoom: string | undefined;
    if (!dto.active) {
      const room = await this.activeRoom(host._id);
      if (room && room.status === RoomStatus.OPEN && room.participantCount <= 1) {
        await this.roomsService.close(String(room._id), this.hostJwt(host, user.username));
        closedRoom = String(room._id);
      }
    }
    await this.adminAction(actor, host, dto.active ? 'activated' : 'deactivated', `Account ${dto.active ? 'activated' : 'deactivated'}${dto.reason ? `: ${dto.reason}` : ''}${closedRoom ? ' (empty room closed)' : ''}`, { reason: dto.reason, closedRoom });
    return this.detail(code);
  }

  async updateSettings(code: string, actor: JwtUser, dto: HostSettingsDto) {
    const host = await this.byCode(code);
    const changes: Record<string, unknown> = {};
    if (dto.group && dto.group !== host.group) { changes.group = { from: host.group, to: dto.group }; host.group = dto.group; }
    if (dto.autoOpenRoom !== undefined && dto.autoOpenRoom !== host.autoOpenRoom) { changes.autoOpenRoom = dto.autoOpenRoom; host.autoOpenRoom = dto.autoOpenRoom; }
    const t = host.roomTemplate ?? ({} as any);
    for (const k of ['title', 'platform', 'description', 'requirements'] as const) {
      const v = dto[k === 'title' ? 'roomTitle' : k === 'description' ? 'roomDescription' : k === 'requirements' ? 'roomRequirements' : 'platform'];
      if (v !== undefined && v !== t[k]) { changes[`room.${k}`] = v; t[k] = v; }
    }
    host.roomTemplate = t;
    host.markModified('roomTemplate');
    if (!Object.keys(changes).length) return this.detail(code);
    await host.save();
    await this.adminAction(actor, host, 'settings_updated', `Settings updated (${Object.keys(changes).join(', ')})`, changes);
    return this.detail(code);
  }

  // ---------------------------------------------------------------- room actions

  async openRoom(code: string, actor: JwtUser) {
    const host = await this.byCode(code);
    const r = await this.openRoomFor(host, actor);
    if (!r.created) throw new ConflictException(`${code} already has an active room`);
    await this.audit.log({ actor, action: 'host.room_opened', targetType: 'host_account', targetId: host._id, metadata: { code, roomId: r.roomId } });
    return this.detail(code);
  }

  async closeRoom(code: string, actor: JwtUser) {
    const { host, jwt } = await this.asHost(code);
    const room = await this.activeRoom(host._id);
    if (!room) throw new ConflictException(`${code} has no active room`);
    if (room.status === RoomStatus.IN_PROGRESS) {
      throw new ConflictException('A match is being played in this room. It closes by itself once the result is confirmed.');
    }
    await this.roomsService.close(String(room._id), jwt);
    await this.adminAction(actor, host, 'room_closed', `Room "${room.title}" closed`, { roomId: String(room._id), players: room.participantCount - 1 }, room._id);
    return this.detail(code);
  }

  async updateRoom(code: string, actor: JwtUser, dto: HostRoomUpdateDto) {
    const { host, jwt } = await this.asHost(code);
    const room = await this.activeRoom(host._id);
    if (!room) throw new ConflictException(`${code} has no active room`);
    await this.roomsService.update(String(room._id), jwt, dto);
    const fields = Object.keys(dto).filter((k) => (dto as any)[k] !== undefined);
    // Never write the in-game password into logs.
    await this.adminAction(actor, host, 'room_updated', `Room details updated (${fields.join(', ')})`, { roomId: String(room._id), fields }, room._id);
    return this.detail(code);
  }

  async startMatch(code: string, actor: JwtUser) {
    const { host, jwt } = await this.asHost(code);
    const room = await this.activeRoom(host._id);
    if (!room) throw new ConflictException(`${code} has no active room`);
    const r = await this.roomsService.start(String(room._id), jwt);
    await this.audit.log({ actor, action: 'host.match_started', targetType: 'host_account', targetId: host._id, metadata: { code, roomId: String(room._id), matchId: r.matchId } });
    return r;
  }

  async roomHistory(code: string, q: HostPageQuery) {
    const host = await this.byCode(code);
    return paginate(this.rooms, { hostAccount: host._id }, q, { select: '-gameRoomPassword -inviteCode' });
  }

  // ---------------------------------------------------------------- joined players

  async players(code: string, q: HostPageQuery) {
    const host = await this.byCode(code);
    const page = await paginate<any>(this.joins, { host: host._id }, q, {
      sort: { joinedAt: -1 },
      populate: [{ path: 'player', select: 'username status' }, { path: 'room', select: 'title status' }, { path: 'match', select: 'status sides winnerSide confirmedAt' }],
    });
    const profiles = await this.profiles.find({ user: { $in: page.items.map((e) => e.player?._id).filter(Boolean) } }).select('user avatarUrl elo efootballId').lean();
    const byUser = new Map(profiles.map((p) => [String(p.user), p]));
    return {
      ...page,
      items: page.items.map((e) => {
        const playerId = String(e.player?._id ?? e.player);
        const m = e.match;
        let result: string | null = null;
        if (m?.status === MatchStatus.CONFIRMED) {
          const side = m.sides.findIndex((s: any) => s.users.some((u: any) => String(u) === playerId));
          result = m.winnerSide == null ? 'draw' : m.winnerSide === side ? 'player_won' : 'host_won';
        }
        return {
          _id: String(e._id), playerId, username: e.player?.username ?? e.playerUsername, playerStatus: e.player?.status,
          avatarUrl: byUser.get(playerId)?.avatarUrl, elo: byUser.get(playerId)?.elo,
          joinedAt: e.joinedAt, rejoinedAt: e.rejoinedAt,
          room: e.room ? { _id: String(e.room._id), title: e.room.title, status: e.room.status } : null,
          match: m ? { _id: String(m._id), status: m.status, score: m.sides?.map((s: any) => s.score ?? null), confirmedAt: m.confirmedAt } : null,
          result,
        };
      }),
    };
  }

  // ---------------------------------------------------------------- notifications

  async listNotifications(code: string, q: HostPageQuery & { unread?: boolean }) {
    const host = await this.byCode(code);
    const filter: Record<string, unknown> = { 'data.hostAccountId': String(host._id) };
    if (q.unread) filter.read = false;
    return paginate(this.notificationsModel, filter, q, { populate: { path: 'actor', select: 'username' } });
  }

  async markNotificationRead(code: string, id: string) {
    const host = await this.byCode(code);
    const res = await this.notificationsModel.updateOne({ _id: id, 'data.hostAccountId': String(host._id) }, { $set: { read: true } });
    if (!res.matchedCount) throw new NotFoundException('Notification not found');
    await this.emitUpdate(code);
    return { ok: true };
  }

  async markAllNotificationsRead(code: string) {
    const host = await this.byCode(code);
    const res = await this.notificationsModel.updateMany({ 'data.hostAccountId': String(host._id), read: false }, { $set: { read: true } });
    await this.emitUpdate(code);
    return { updated: res.modifiedCount };
  }

  // ---------------------------------------------------------------- matches + results

  async listMatches(code: string, q: HostPageQuery) {
    const host = await this.byCode(code);
    const roomIds = await this.rooms.find({ hostAccount: host._id }).distinct('_id');
    const page = await paginate<any>(this.matches, { room: { $in: roomIds } }, q, {
      populate: [{ path: 'sides.users', select: 'username' }, { path: 'room', select: 'title' }],
    });
    const results = await this.results.find({ match: { $in: page.items.map((m) => m._id) } }).sort({ createdAt: -1 })
      .populate('submittedBy respondedBy resolvedBy', 'username').lean();
    const hostUserId = String((host.user as any)._id);
    return {
      ...page,
      items: page.items.map((m) => {
        const hostSide = m.sides.findIndex((s: any) => s.users.some((u: any) => String(u._id ?? u) === hostUserId));
        return {
          ...m,
          hostSide,
          opponents: (m.sides[1 - hostSide]?.users ?? []).map((u: any) => ({ _id: String(u._id), username: u.username })),
          results: results.filter((r) => String(r.match) === String(m._id)),
        };
      }),
    };
  }

  private async hostMatch(host: HostAccountDocument, matchId: string) {
    const match = await this.matches.findById(matchId).select('room').lean();
    if (!match?.room || !(await this.rooms.exists({ _id: match.room, hostAccount: host._id }))) {
      throw new NotFoundException('That match is not in this host account\'s rooms');
    }
    return match;
  }

  async submitResult(code: string, actor: JwtUser, matchId: string, dto: { scoreA: number; scoreB: number; notes?: string }) {
    const { host, jwt } = await this.asHost(code);
    await this.hostMatch(host, matchId);
    const r = await this.resultsService.submit(matchId, jwt, { scoreA: dto.scoreA, scoreB: dto.scoreB, notes: dto.notes } as any);
    await this.audit.log({ actor, action: 'host.result_submitted', targetType: 'host_account', targetId: host._id, metadata: { code, matchId, scoreA: dto.scoreA, scoreB: dto.scoreB } });
    return r;
  }

  private async hostResult(host: HostAccountDocument, resultId: string) {
    const result = await this.results.findById(resultId).select('match').lean();
    if (!result) throw new NotFoundException('Result not found');
    await this.hostMatch(host, String(result.match));
    return result;
  }

  async confirmResult(code: string, actor: JwtUser, resultId: string) {
    const { host, jwt } = await this.asHost(code);
    const result = await this.hostResult(host, resultId);
    const r = await this.resultsService.confirm(resultId, jwt);
    await this.audit.log({ actor, action: 'host.result_confirmed', targetType: 'host_account', targetId: host._id, metadata: { code, matchId: String(result.match), resultId } });
    return r;
  }

  async disputeResult(code: string, actor: JwtUser, resultId: string, reason: string) {
    const { host, jwt } = await this.asHost(code);
    const result = await this.hostResult(host, resultId);
    const r = await this.resultsService.dispute(resultId, jwt, reason);
    await this.activity(host._id, 'result.disputed', `Host disputed the submitted score: ${reason}`, { actor, match: result.match });
    return r;
  }

  // ---------------------------------------------------------------- chat

  async messages(code: string, roomId?: string) {
    const { host, jwt } = await this.asHost(code);
    const id = roomId ?? (host.currentRoom ? String(host.currentRoom) : null);
    if (!id) return { room: null, messages: [] };
    const room = await this.hostRoom(host._id, id);
    return { room: { _id: String(room._id), title: room.title, status: room.status }, messages: await this.roomsService.listMessages(id, jwt) };
  }

  async postMessage(code: string, actor: JwtUser, roomId: string, body: string) {
    const { host, jwt } = await this.asHost(code);
    await this.hostRoom(host._id, roomId);
    const msg = await this.roomsService.postMessage(roomId, jwt, body);
    await this.audit.log({ actor, action: 'host.chat_message', targetType: 'host_account', targetId: host._id, metadata: { code, roomId, messageId: msg._id } });
    return msg;
  }

  // ---------------------------------------------------------------- activity

  async activityLog(code: string, q: HostPageQuery & { type?: string }) {
    const host = await this.byCode(code);
    const filter: Record<string, unknown> = { host: host._id };
    if (q.type) filter.type = { $regex: `^${escapeRegex(q.type)}` };
    return paginate(this.activities, filter, q, {
      populate: [{ path: 'actor', select: 'username role' }, { path: 'player', select: 'username' }, { path: 'room', select: 'title' }],
    });
  }
}
