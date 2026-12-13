import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { randomBytes } from 'node:crypto';
import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import {
  MatchCategory, MatchStatus, MatchType, NotificationType, ROLE_RANK, Role, RoomStatus, RoomVisibility, SocketEvent,
} from '@kickoff/shared';
import { Room, RoomParticipant, type RoomDocument, type RoomParticipantDocument } from './schemas/room.schema.js';
import { Match, type MatchDocument } from '../matches/schemas/match.schema.js';
import { PlayerProfile, type PlayerProfileDocument } from '../profiles/schemas/player-profile.schema.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { RealtimeGateway } from '../notifications/realtime.gateway.js';
import { SettingsService } from '../settings/settings.service.js';
import { AuditService } from '../audit/audit.service.js';
import { DomainEvents } from '../../common/events/domain-events.js';
import { escapeRegex, paginate } from '../../common/utils/pagination.js';
import type { JwtUser } from '../../common/decorators/auth.decorators.js';
import type { CreateRoomDto, RoomListQuery, UpdateRoomDto } from './dto/room.dto.js';

const ACTIVE_STATUSES = [RoomStatus.OPEN, RoomStatus.FULL, RoomStatus.IN_PROGRESS];

@Injectable()
export class RoomsService {
  constructor(
    @InjectModel(Room.name) private readonly rooms: Model<RoomDocument>,
    @InjectModel(RoomParticipant.name) private readonly participants: Model<RoomParticipantDocument>,
    @InjectModel(Match.name) private readonly matches: Model<MatchDocument>,
    @InjectModel(PlayerProfile.name) private readonly profiles: Model<PlayerProfileDocument>,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeGateway,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    events: DomainEvents,
  ) {
    events.on('match.confirmed', async ({ matchId }) => {
      const room = await this.rooms.findOneAndUpdate(
        { match: matchId, status: RoomStatus.IN_PROGRESS },
        { $set: { status: RoomStatus.COMPLETED, closedAt: new Date() } },
        { returnDocument: 'after' },
      );
      if (room) await this.broadcast(String(room._id));
    });
  }

  private async broadcast(roomId: string) {
    const room = await this.rooms.findById(roomId).populate('owner', 'username').lean();
    if (!room) return;
    const summary = this.publicView(room);
    this.realtime.emitToRoom(roomId, SocketEvent.ROOM_UPDATED, summary);
    if (room.visibility === RoomVisibility.PUBLIC) this.realtime.emitLobby(SocketEvent.ROOM_LIST_CHANGED, summary);
  }

  /** Room data safe for anyone allowed to see the room (no credentials). */
  private publicView(room: any) {
    const { gameRoomId, gameRoomPassword, inviteCode, invited, ...rest } = room;
    return { ...rest, hasCredentials: Boolean(gameRoomId) };
  }

  async create(user: JwtUser, dto: CreateRoomDto) {
    const s = await this.settings.get();
    const open = await this.rooms.countDocuments({ owner: user.sub, status: { $in: ACTIVE_STATUSES } });
    if (open >= s.maxOpenRoomsPerUser) throw new BadRequestException(`You can have at most ${s.maxOpenRoomsPerUser} active rooms`);
    const capacity = dto.matchType === MatchType.TWO_V_TWO ? 4 : 2;
    const room = await this.rooms.create({
      ...dto,
      owner: user.sub,
      capacity,
      participantCount: 1,
      expiresAt: new Date(Date.now() + (s.roomOpenHours ?? 5) * 3_600_000),
      inviteCode: dto.visibility === RoomVisibility.PRIVATE ? randomBytes(6).toString('base64url') : undefined,
    });
    await this.participants.create({ room: room._id, user: user.sub, isOwner: true, team: 0 });
    await this.broadcast(String(room._id));
    return this.getForUser(String(room._id), user);
  }

  listPublic(q: RoomListQuery) {
    const filter: Record<string, unknown> = {
      visibility: RoomVisibility.PUBLIC,
      status: q.status ?? { $in: [RoomStatus.OPEN, RoomStatus.FULL, RoomStatus.IN_PROGRESS] },
    };
    if (q.platform) filter.platform = q.platform;
    if (q.matchType) filter.matchType = q.matchType;
    if (q.search) filter.title = { $regex: escapeRegex(q.search), $options: 'i' };
    return paginate(this.rooms, filter, q, {
      sort: { status: 1, createdAt: -1 },
      select: '-gameRoomId -gameRoomPassword -inviteCode -invited',
      populate: { path: 'owner', select: 'username' },
    });
  }

  async listMine(userId: string, active = true) {
    const joined = await this.participants.find({ user: userId }).distinct('room');
    const filter: Record<string, unknown> = { _id: { $in: joined } };
    if (active) filter.status = { $in: ACTIVE_STATUSES };
    return this.rooms.find(filter).sort({ updatedAt: -1 }).limit(50).populate('owner', 'username').lean();
  }

  private async access(room: RoomDocument | any, user: JwtUser | undefined, code?: string) {
    const userId = user?.sub;
    const isOwner = userId != null && String(room.owner?._id ?? room.owner) === userId;
    const isParticipant = userId ? Boolean(await this.participants.exists({ room: room._id, user: userId })) : false;
    const isInvited = userId ? (room.invited ?? []).some((u: any) => String(u) === userId) : false;
    const codeOk = Boolean(code && room.inviteCode && code === room.inviteCode);
    const isStaff = user ? ROLE_RANK[user.role] >= ROLE_RANK[Role.ADMIN] : false;
    const canView = room.visibility === RoomVisibility.PUBLIC || isOwner || isParticipant || isInvited || codeOk || isStaff;
    return { isOwner, isParticipant, isInvited, codeOk, isStaff, canView };
  }

  async getForUser(id: string, user: JwtUser | undefined, code?: string) {
    const room = await this.rooms.findById(id).select('+inviteCode').populate('owner', 'username').lean();
    if (!room) throw new NotFoundException('Room not found');
    const acc = await this.access(room, user, code);
    if (!acc.canView) throw new NotFoundException('Room not found'); // don't reveal private rooms exist
    const parts = await this.participants.find({ room: room._id }).populate('user', 'username').sort({ createdAt: 1 }).lean();
    const profiles = await this.profiles.find({ user: { $in: parts.map((p: any) => p.user._id) } }).select('user avatarUrl elo efootballId platform').lean();
    const byUser = new Map(profiles.map((p) => [String(p.user), p]));
    const base: any = this.publicView(room);
    base.participants = parts.map((p: any) => ({
      id: String(p.user._id), username: p.user.username, isOwner: p.isOwner, team: p.team, joinedAt: p.createdAt,
      profile: byUser.get(String(p.user._id)),
    }));
    // Credentials only for people actually in the room (and staff monitoring it).
    if (acc.isOwner || acc.isParticipant || acc.isStaff) {
      base.gameRoomId = room.gameRoomId;
      base.gameRoomPassword = room.gameRoomPassword;
    }
    if (acc.isOwner && room.inviteCode) base.inviteCode = room.inviteCode;
    base.viewer = { isOwner: acc.isOwner, isParticipant: acc.isParticipant, isInvited: acc.isInvited };
    return base;
  }

  /**
   * Race-safe join: the unique (room,user) index blocks duplicate joins and the
   * conditional $inc only succeeds while a seat is free.
   */
  async join(id: string, user: JwtUser, code?: string) {
    const room = await this.rooms.findById(id).select('+inviteCode');
    if (!room) throw new NotFoundException('Room not found');
    const acc = await this.access(room, user, code);
    if (room.visibility === RoomVisibility.PRIVATE && !acc.isInvited && !acc.codeOk && !acc.isOwner) {
      throw new NotFoundException('Room not found');
    }
    if (acc.isParticipant) throw new ConflictException('You are already in this room');
    if (room.status !== RoomStatus.OPEN) throw new ConflictException(`Room is ${room.status.replace('_', ' ')}`);
    if (room.minElo) {
      const p = await this.profiles.findOne({ user: user.sub }).select('elo').lean();
      if ((p?.elo ?? 0) < room.minElo) throw new ForbiddenException(`This room requires ELO ${room.minElo}+`);
    }

    try {
      await this.participants.create({ room: room._id, user: user.sub, team: room.participantCount % 2 });
    } catch (err: any) {
      if (err?.code === 11000) throw new ConflictException('You are already in this room');
      throw err;
    }
    const updated = await this.rooms.findOneAndUpdate(
      { _id: room._id, status: RoomStatus.OPEN, $expr: { $lt: ['$participantCount', '$capacity'] } },
      { $inc: { participantCount: 1 } },
      { returnDocument: 'after' },
    );
    if (!updated) {
      await this.participants.deleteOne({ room: room._id, user: user.sub });
      throw new ConflictException('Room just filled up');
    }
    if (updated.participantCount >= updated.capacity) {
      await this.rooms.updateOne({ _id: room._id, status: RoomStatus.OPEN }, { $set: { status: RoomStatus.FULL } });
    }
    await this.notifications.notify({
      user: room.owner, type: NotificationType.ROOM_JOIN, actor: user.sub,
      title: `${user.username} joined "${room.title}"`, link: `/app/rooms/${room._id}`,
      body: `${user.username} joined your room "${room.title}". Open the room to share the eFootball room ID and start the match.`,
      email: true,
    });
    await this.broadcast(id);
    return this.getForUser(id, user);
  }

  async leave(id: string, user: JwtUser) {
    const room = await this.rooms.findById(id);
    if (!room) throw new NotFoundException('Room not found');
    if (String(room.owner) === user.sub) throw new BadRequestException('Owners close the room instead of leaving');
    if (![RoomStatus.OPEN, RoomStatus.FULL].includes(room.status as any)) throw new ConflictException('You cannot leave once the match has started');
    const res = await this.participants.deleteOne({ room: room._id, user: user.sub });
    if (!res.deletedCount) throw new NotFoundException('You are not in this room');
    await this.rooms.updateOne(
      { _id: room._id },
      [{ $set: { participantCount: { $max: [1, { $subtract: ['$participantCount', 1] }] }, status: { $cond: [{ $eq: ['$status', RoomStatus.FULL] }, RoomStatus.OPEN, '$status'] } } }],
    );
    await this.broadcast(id);
    return { ok: true };
  }

  async kick(id: string, user: JwtUser, targetId: string) {
    const room = await this.ownedRoom(id, user);
    if (targetId === user.sub) throw new BadRequestException('You cannot remove yourself');
    if (![RoomStatus.OPEN, RoomStatus.FULL].includes(room.status as any)) throw new ConflictException('Match already started');
    const res = await this.participants.deleteOne({ room: room._id, user: targetId });
    if (!res.deletedCount) throw new NotFoundException('Player is not in this room');
    await this.rooms.updateOne(
      { _id: room._id },
      [{ $set: { participantCount: { $max: [1, { $subtract: ['$participantCount', 1] }] }, status: RoomStatus.OPEN } }],
    );
    await this.broadcast(id);
    return { ok: true };
  }

  private async ownedRoom(id: string, user: JwtUser) {
    const room = await this.rooms.findById(id).select('+inviteCode');
    if (!room) throw new NotFoundException('Room not found');
    if (String(room.owner) !== user.sub) throw new ForbiddenException('Only the room owner can do this');
    return room;
  }

  async update(id: string, user: JwtUser, dto: UpdateRoomDto) {
    const room = await this.ownedRoom(id, user);
    if (!ACTIVE_STATUSES.includes(room.status as any)) throw new ConflictException('Room is closed');
    Object.assign(room, dto);
    await room.save();
    await this.broadcast(id);
    return this.getForUser(id, user);
  }

  async invite(id: string, user: JwtUser, userIds: string[]) {
    const room = await this.rooms.findById(id).select('+inviteCode');
    if (!room) throw new NotFoundException('Room not found');
    const isMember = String(room.owner) === user.sub || (await this.participants.exists({ room: room._id, user: user.sub }));
    if (!isMember) throw new ForbiddenException('Only room members can invite');
    if (room.status !== RoomStatus.OPEN) throw new ConflictException('Room is not open');
    const ids = [...new Set(userIds)].filter((u) => u !== user.sub);
    await this.rooms.updateOne({ _id: room._id }, { $addToSet: { invited: { $each: ids.map((i) => new Types.ObjectId(i)) } } });
    const link = room.inviteCode ? `/app/rooms/${room._id}?code=${room.inviteCode}` : `/app/rooms/${room._id}`;
    await this.notifications.notifyMany(ids, {
      type: NotificationType.ROOM_INVITE, actor: user.sub,
      title: `${user.username} invited you to "${room.title}"`, body: `${room.matchType} · ${room.platform}`, link,
      data: { roomId: String(room._id) },
    });
    return { invited: ids.length };
  }

  /** Owner starts the match once the room is full: creates the match record that results attach to. */
  async start(id: string, user: JwtUser) {
    const room = await this.ownedRoom(id, user);
    if (room.status !== RoomStatus.FULL) throw new ConflictException('The room must be full to start');
    const parts = await this.participants.find({ room: room._id }).sort({ createdAt: 1 }).lean();
    const sideA = parts.filter((p) => p.team === 0).map((p) => p.user);
    const sideB = parts.filter((p) => p.team === 1).map((p) => p.user);
    if (!sideA.length || !sideB.length || sideA.length !== sideB.length) throw new ConflictException('Teams are unbalanced');
    const locked = await this.rooms.findOneAndUpdate(
      { _id: room._id, status: RoomStatus.FULL },
      { $set: { status: RoomStatus.IN_PROGRESS } },
      { returnDocument: 'after' },
    );
    if (!locked) throw new ConflictException('Room state changed, please refresh');
    const match = await this.matches.create({
      category: room.matchType === MatchType.RANKED ? MatchCategory.COMPETITIVE : MatchCategory.CASUAL,
      matchType: room.matchType,
      platform: room.platform,
      room: room._id,
      sides: [{ users: sideA }, { users: sideB }],
      participants: [...sideA, ...sideB],
      status: MatchStatus.AWAITING_RESULT,
    });
    await this.rooms.updateOne({ _id: room._id }, { $set: { match: match._id } });
    await this.notifications.notifyMany(parts.map((p) => p.user).filter((u) => String(u) !== user.sub), {
      type: NotificationType.ROOM_JOIN, actor: user.sub, title: `Match started in "${room.title}"`,
      body: 'Play in eFootball, then submit the result here.', link: `/app/matches/${match._id}`,
    });
    await this.broadcast(id);
    return { matchId: String(match._id) };
  }

  /** Close rooms nobody joined once their open window ends. */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async expireIdleRooms() {
    if (process.env.NODE_ENV === 'test') return;
    await this.expireNow();
  }

  async expireNow(now = new Date()) {
    const due = await this.rooms
      .find({ status: RoomStatus.OPEN, participantCount: { $lte: 1 }, expiresAt: { $lte: now } })
      .select('_id owner title')
      .limit(500)
      .lean();
    for (const r of due) {
      const res = await this.rooms.updateOne(
        { _id: r._id, status: RoomStatus.OPEN, participantCount: { $lte: 1 } },
        { $set: { status: RoomStatus.CANCELLED, closedAt: now } },
      );
      if (!res.modifiedCount) continue;
      await this.notifications
        .notify({ user: r.owner, type: NotificationType.SYSTEM, title: `Room "${r.title}" closed`, body: 'Nobody joined before the open time ended. Create a new room any time.', link: '/app/rooms' })
        .catch(() => undefined);
      await this.broadcast(String(r._id));
    }
    return due.length;
  }

  async close(id: string, user: JwtUser) {
    const room = await this.rooms.findById(id);
    if (!room) throw new NotFoundException('Room not found');
    const isStaff = ROLE_RANK[user.role] >= ROLE_RANK[Role.ADMIN];
    if (String(room.owner) !== user.sub && !isStaff) throw new ForbiddenException('Only the room owner can close it');
    if (room.status === RoomStatus.IN_PROGRESS) {
      const m = room.match ? await this.matches.findById(room.match).select('status').lean() : null;
      if (m && m.status !== MatchStatus.AWAITING_RESULT) throw new ConflictException('A result is being processed for this match');
      if (m) await this.matches.updateOne({ _id: m._id }, { $set: { status: MatchStatus.CANCELLED } });
    }
    if (![...ACTIVE_STATUSES].includes(room.status as any)) throw new ConflictException('Room is already closed');
    room.status = RoomStatus.CANCELLED;
    room.closedAt = new Date();
    await room.save();
    if (isStaff && String(room.owner) !== user.sub) {
      await this.audit.log({ actor: user, action: 'room.closed_by_staff', targetType: 'room', targetId: room._id });
    }
    await this.broadcast(id);
    return { ok: true };
  }

  /** Admin room monitoring (all rooms incl. private). */
  listAll(q: RoomListQuery & { visibility?: string }) {
    const filter: Record<string, unknown> = {};
    if (q.status) filter.status = q.status;
    if (q.platform) filter.platform = q.platform;
    if (q.visibility) filter.visibility = q.visibility;
    if (q.search) filter.title = { $regex: escapeRegex(q.search), $options: 'i' };
    return paginate(this.rooms, filter, q, { populate: { path: 'owner', select: 'username' }, select: '-gameRoomPassword' });
  }
}
