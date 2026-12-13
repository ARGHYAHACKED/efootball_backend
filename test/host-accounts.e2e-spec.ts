import { vi } from 'vitest';
import { HostsService } from '../src/modules/hosts/hosts.service.js';
import { HostShiftService } from '../src/modules/hosts/host-shift.service.js';
import { computeShift } from '../src/modules/hosts/host-utils.js';
import { RoomsService } from '../src/modules/rooms/rooms.service.js';
import { MailService } from '../src/modules/notifications/mail.service.js';
import { RealtimeGateway } from '../src/modules/notifications/realtime.gateway.js';
import { createTestApp, type TestUser } from './helpers.js';

const H = 3_600_000;
const BASE = '/super-admin/hosts';

async function waitFor<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 3000): Promise<T> {
  const end = Date.now() + ms;
  let v = await fn();
  while (!ok(v) && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 50));
    v = await fn();
  }
  return v;
}

describe('Platform host accounts (e2e)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let sa: TestUser;
  let admin: TestUser;
  let player: TestUser;
  let player2: TestUser;
  let hosts: HostsService;
  let anchor: Date;

  const setAnchor = (at: Date, extra: Record<string, unknown> = {}) =>
    t.model('HostShiftState').updateOne({ key: 'global' }, { $set: { anchorAt: at, paused: false, ...extra }, $unset: { pausedGroup: 1, pausedAt: 1 } }, { upsert: true });
  const hostRoom = async (code: string) => {
    const h = await t.model('HostAccount').findOne({ code }).lean<any>();
    return t.model('Room').findOne({ hostAccount: h._id, status: { $in: ['open', 'full', 'in_progress'] } }).lean<any>();
  };

  beforeAll(async () => {
    t = await createTestApp();
    sa = await t.register({ role: 'super_admin' });
    admin = await t.register({ role: 'admin', permissions: ['rooms.monitor', 'users.manage'] });
    player = await t.register({ profile: { elo: 1000 } });
    player2 = await t.register();
    hosts = t.app.get(HostsService);
  }, 120_000);

  afterAll(async () => {
    await t?.app.close();
  });

  it('creates all 48 accounts once, split into groups A/B/C, and re-running creates nothing', async () => {
    const first = await t.as(sa).post(`${BASE}/initialize`).expect(201);
    expect(first.body).toMatchObject({ created: 48, total: 48 });
    const again = await t.as(sa).post(`${BASE}/initialize`).expect(201);
    expect(again.body).toMatchObject({ created: 0, existing: 48, total: 48 });
    await hosts.ensureAccounts(); // a third, concurrent-style run through the service
    await Promise.all([hosts.ensureAccounts(), hosts.ensureAccounts()]);

    const all = await t.model('HostAccount').find().sort({ number: 1 }).lean<any[]>();
    expect(all).toHaveLength(48);
    expect(all[0].code).toBe('HOST-001');
    expect(all[47].code).toBe('HOST-048');
    expect(new Set(all.map((h) => String(h._id))).size).toBe(48);
    expect(new Set(all.map((h) => String(h.user))).size).toBe(48);
    expect(all.filter((h) => h.group === 'A').map((h) => h.number)).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
    expect(all.filter((h) => h.group === 'B').map((h) => h.number)).toEqual(Array.from({ length: 16 }, (_, i) => i + 17));
    expect(all.filter((h) => h.group === 'C').map((h) => h.number)).toEqual(Array.from({ length: 16 }, (_, i) => i + 33));

    const users = await t.model('User').find({ isHost: true }).select('+passwordHash').lean<any[]>();
    expect(users).toHaveLength(48);
    expect(users.every((u) => !u.passwordHash && u.role === 'player' && u.username.startsWith('OfficialHost_'))).toBe(true);
    // No player profile: hosts never get stats, ELO or a public profile.
    expect(await t.model('PlayerProfile').countDocuments({ user: { $in: users.map((u) => u._id) } })).toBe(0);
    const audit = await t.model('AuditLog').findOne({ action: 'host.accounts_initialized' }).lean();
    expect(audit).toBeTruthy();
  });

  it('only super admins can manage host accounts; host accounts cannot sign in', async () => {
    await t.api().get(`/api/v1${BASE}`).expect(401);
    await t.as(player).get(BASE).expect(403);
    await t.as(admin).get(BASE).expect(403);
    await t.as(admin).post(`${BASE}/initialize`).expect(403);
    await t.as(player).get(`${BASE}/HOST-001`).expect(403);
    await t.as(sa).get(`${BASE}/NOT-A-HOST`).expect(400);
    await t.as(sa).get(`${BASE}/HOST-099`).expect(404);

    await t.api().post('/api/v1/auth/login').send({ identifier: 'OfficialHost_001', password: 'password123' }).expect(401);
    await t.api().post('/api/v1/auth/login').send({ identifier: 'host-001@hosts.kickoffarena.invalid', password: 'password123' }).expect(401);
    await t.api().post('/api/v1/auth/forgot-password').send({ email: 'host-001@hosts.kickoffarena.invalid' });
    const u = await t.model('User').findOne({ username: 'OfficialHost_001' }).select('+passwordResetTokenHash').lean<any>();
    expect(u.passwordResetTokenHash).toBeUndefined();
    // No privilege escalation: a host account cannot be promoted to staff.
    await t.as(sa).post('/super-admin/admins', { existingUsername: 'OfficialHost_001', permissions: ['users.manage'] }).expect(400);
    expect((await t.model('User').findOne({ username: 'OfficialHost_001' }).lean<any>()).role).toBe('player');
    // Players cannot register look-alike names.
    await t.api().post('/api/v1/auth/register').send({ email: 'fake@test.local', username: 'OfficialHost_999', password: 'password123' }).expect(409);
  });

  it('lists, filters, searches and paginates the 48 accounts; detail never exposes secrets', async () => {
    const page1 = await t.as(sa).get(`${BASE}?limit=20`).expect(200);
    expect(page1.body.total).toBe(48);
    expect(page1.body.pages).toBe(3);
    expect(page1.body.items).toHaveLength(20);
    const page3 = await t.as(sa).get(`${BASE}?limit=20&page=3`).expect(200);
    expect(page3.body.items.map((r: any) => r.code)).toContain('HOST-048');

    const groupB = await t.as(sa).get(`${BASE}?filter=group_b&limit=50`).expect(200);
    expect(groupB.body.total).toBe(16);
    expect(groupB.body.items.every((r: any) => r.group === 'B')).toBe(true);
    const search = await t.as(sa).get(`${BASE}?search=HOST-005`).expect(200);
    expect(search.body.items.map((r: any) => r.code)).toEqual(['HOST-005']);

    const d = await t.as(sa).get(`${BASE}/host-001`).expect(200); // case-insensitive code
    expect(d.body).toMatchObject({ code: 'HOST-001', group: 'A', active: true, classification: 'platform_host' });
    expect(d.body.user.username).toBe('OfficialHost_001');
    const raw = JSON.stringify(d.body);
    expect(raw).not.toMatch(/passwordHash|password_hash|accessToken|refreshToken|hosts\.kickoffarena\.invalid/);

    const summary = await t.as(sa).get(`${BASE}/summary`).expect(200);
    expect(summary.body).toMatchObject({ total: 48, active: 48, inactive: 0 });
  });

  it('the on-duty group opens one room per account, never duplicates, and rooms belong to the right host', async () => {
    anchor = new Date();
    await setAnchor(anchor);
    const r1 = await hosts.tick(new Date(anchor.getTime() + 60_000));
    expect(r1.group).toBe('A');
    expect(r1.opened).toBe(16);
    // Two schedulers at once (e.g. two Render instances during a deploy) still make no duplicates.
    await Promise.all([hosts.tick(new Date(anchor.getTime() + 120_000)), hosts.tick(new Date(anchor.getTime() + 120_000))]);
    const rooms = await t.model('Room').find({ hostAccount: { $ne: null }, status: 'open' }).lean<any[]>();
    expect(rooms).toHaveLength(16);
    expect(new Set(rooms.map((r) => String(r.hostAccount))).size).toBe(16);

    const h1 = await t.model('HostAccount').findOne({ code: 'HOST-001' }).lean<any>();
    const room = await hostRoom('HOST-001');
    expect(String(room.owner)).toBe(String(h1.user));
    expect(String(room.hostAccount)).toBe(String(h1._id));
    expect(room.matchType).toBe('friendly');
    expect(room.visibility).toBe('public');
    expect(String(h1.currentRoom)).toBe(String(room._id));
    // Group B/C accounts stay idle while A is on duty.
    expect(await hostRoom('HOST-017')).toBeNull();

    // Shown to players as an official platform room.
    const pub = await t.api().get(`/api/v1/rooms/${room._id}`).expect(200);
    expect(pub.body.officialHost).toBe(true);
    expect(pub.body.participants[0]).toMatchObject({ officialHost: true, isOwner: true });

    await t.as(sa).post(`${BASE}/HOST-001/room/open`).expect(409); // already has an active room
  });

  it('a player joining a host room saves the join, alerts super admins in real time and by email (status recorded)', async () => {
    const gateway = t.app.get(RealtimeGateway);
    const spy = vi.spyOn(gateway, 'emitToUser');
    const room = await hostRoom('HOST-001');
    await t.as(player).post(`/rooms/${room._id}/join`).expect(201);

    const h1 = await t.model('HostAccount').findOne({ code: 'HOST-001' }).lean<any>();
    const ev = await t.model('HostJoinEvent').findOne({ room: room._id, player: player.id }).lean<any>();
    expect(ev).toBeTruthy();
    expect(String(ev.host)).toBe(String(h1._id));
    expect(h1.playersJoined).toBe(1);

    const notes = await t.model('Notification').find({ 'data.hostAccountId': String(h1._id) }).lean<any[]>();
    expect(notes).toHaveLength(1);
    expect(String(notes[0].user)).toBe(sa.id);
    expect(notes[0].title).toBe('New player joined HOST-001');
    expect(notes[0].body).toContain(player.username);
    expect(notes[0].body).toContain(String(room._id));
    expect(notes[0].link).toBe('/super-admin/bot-users/HOST-001');
    expect(spy.mock.calls.some(([uid, event]) => uid === sa.id && event === 'host:joined')).toBe(true);
    expect(spy.mock.calls.some(([uid, event]) => uid === sa.id && event === 'notification:new')).toBe(true);
    spy.mockRestore();
    // The password-less host user itself gets no duplicate "joined" notification.
    expect(await t.model('Notification').countDocuments({ user: h1.user, type: 'room_join' })).toBe(0);

    // SMTP is not configured in tests: the attempt is recorded as skipped, with the reason.
    const n = await waitFor(() => t.model('Notification').findById(notes[0]._id).lean<any>(), (x) => x.emailStatus !== 'pending');
    expect(n.emailStatus).toBe('skipped');
    expect(n.emailError).toMatch(/SMTP/);

    // Leaving and joining again does not alert twice.
    await t.as(player).post(`/rooms/${room._id}/leave`).expect(201);
    await t.as(player).post(`/rooms/${room._id}/join`).expect(201);
    expect(await t.model('Notification').countDocuments({ 'data.hostAccountId': String(h1._id) })).toBe(1);
    expect(await t.model('HostJoinEvent').countDocuments({ room: room._id })).toBe(1);

    const players = await t.as(sa).get(`${BASE}/HOST-001/players`).expect(200);
    expect(players.body.items[0]).toMatchObject({ playerId: player.id, username: player.username });
    const inbox = await t.as(sa).get(`${BASE}/HOST-001/notifications`).expect(200);
    expect(inbox.body.total).toBe(1);
    expect(inbox.body.items[0].read).toBe(false);
    await t.as(sa).patch(`${BASE}/HOST-001/notifications/${inbox.body.items[0]._id}/read`).expect(200);
    expect((await t.as(sa).get(`${BASE}/HOST-001/notifications?unread=true`).expect(200)).body.total).toBe(0);
  });

  it('records sent and failed email delivery for join alerts', async () => {
    const mail = t.app.get(MailService) as any;
    const original = mail.transporter;
    try {
      mail.transporter = { sendMail: vi.fn().mockResolvedValue({}) };
      const r2 = await hostRoom('HOST-002');
      await t.as(player2).post(`/rooms/${r2._id}/join`).expect(201);
      const h2 = await t.model('HostAccount').findOne({ code: 'HOST-002' }).lean<any>();
      const sent = await waitFor(() => t.model('Notification').findOne({ 'data.hostAccountId': String(h2._id) }).lean<any>(), (x) => x?.emailStatus && x.emailStatus !== 'pending');
      expect(sent.emailStatus).toBe('sent');
      expect(mail.transporter.sendMail).toHaveBeenCalledTimes(1);
      expect(mail.transporter.sendMail.mock.calls[0][0].text).toContain('/super-admin/bot-users/HOST-002');

      mail.transporter = { sendMail: vi.fn().mockRejectedValue(new Error('535 Bad credentials')) };
      const r3 = await hostRoom('HOST-003');
      // One room at a time: player2 is already in HOST-002's room.
      const busy = await t.as(player2).post(`/rooms/${r3._id}/join`).expect(409);
      expect(busy.body.message).toContain('already in the room');
      const player3 = await t.register();
      await t.as(player3).post(`/rooms/${r3._id}/join`).expect(201);
      const h3 = await t.model('HostAccount').findOne({ code: 'HOST-003' }).lean<any>();
      const failed = await waitFor(() => t.model('Notification').findOne({ 'data.hostAccountId': String(h3._id) }).lean<any>(), (x) => x?.emailStatus && x.emailStatus !== 'pending');
      expect(failed.emailStatus).toBe('failed');
      expect(failed.emailError).toContain('535 Bad credentials');
    } finally {
      mail.transporter = original;
    }
    await t.as(sa).patch(`${BASE}/HOST-002/notifications/read-all`).expect(200);
    expect((await t.as(sa).get(`${BASE}/HOST-002`).expect(200)).body.counts.unreadNotifications).toBe(0);
  });

  it('room chat: members talk, the super admin reads and replies as the host, outsiders are refused', async () => {
    const room = await hostRoom('HOST-001');
    await t.as(player).post(`/rooms/${room._id}/messages`, { body: 'Ready when you are' }).expect(201);
    await t.as(player2).get(`/rooms/${room._id}/messages`).expect(403);
    await t.as(player2).post(`/rooms/${room._id}/messages`, { body: 'let me in' }).expect(403);
    await t.as(sa).post(`${BASE}/HOST-001/rooms/${room._id}/messages`, { body: 'Room ID is in the room card. GL!' }).expect(201);
    const chat = await t.as(sa).get(`${BASE}/HOST-001/messages`).expect(200);
    expect(chat.body.messages.map((m: any) => m.body)).toEqual(['Ready when you are', 'Room ID is in the room card. GL!']);
    expect(chat.body.messages[1].author.username).toBe('OfficialHost_001');
    // A host's dashboard cannot reach another host's room.
    await t.as(sa).post(`${BASE}/HOST-002/rooms/${room._id}/messages`, { body: 'x' }).expect(404);
    const mine = await t.as(player).get(`/rooms/${room._id}/messages`).expect(200);
    expect(mine.body).toHaveLength(2);
  });

  it('plays a match through the normal result workflow: casual only, no ELO, host gets no stats', async () => {
    const room = await hostRoom('HOST-001');
    expect(room.status).toBe('full');
    await t.as(sa).patch(`${BASE}/HOST-001/room`, { gameRoomId: '12345678', gameRoomPassword: '4321' }).expect(200);
    const started = await t.as(sa).post(`${BASE}/HOST-001/room/start`).expect(201);
    const matchId = started.body.matchId;
    const match = await t.model('Match').findById(matchId).lean<any>();
    expect(match.category).toBe('casual');

    // While the match waits for a score, the player can't join another room.
    const other = await hostRoom('HOST-005');
    const blocked = await t.as(player).post(`/rooms/${other._id}/join`).expect(409);
    expect(blocked.body.message).toMatch(/already in the room|Finish your current match/);

    // Active match protection: closing, expiry and shift changes leave it alone.
    await t.as(sa).post(`${BASE}/HOST-001/room/close`).expect(409);
    // 8 hours later group B takes over (move the stored anchor back, as if time passed).
    anchor = new Date(Date.now() - 8 * H - 60_000);
    await setAnchor(anchor);
    expect((await hosts.tick()).group).toBe('B');
    expect(await hostRoom('HOST-004')).toBeTruthy(); // A's empty rooms are not closed by the shift change
    expect(await hostRoom('HOST-017')).toBeTruthy(); // B opened its rooms
    await t.app.get(RoomsService).expireNow(new Date(Date.now() + 100 * H));
    expect((await t.model('Room').findById(room._id).lean<any>()).status).toBe('in_progress');

    const sub = await t.as(player).post(`/matches/${matchId}/results`, { scoreA: 1, scoreB: 2 }).expect(201);
    const list = await t.as(sa).get(`${BASE}/HOST-001/matches`).expect(200);
    expect(list.body.items[0]).toMatchObject({ status: 'pending_confirmation', hostSide: 0 });
    expect(list.body.items[0].opponents[0].username).toBe(player.username);
    expect(list.body.items[0].results[0]._id).toBe(sub.body._id);
    await t.as(sa).post(`${BASE}/HOST-002/results/${sub.body._id}/confirm`).expect(404); // not that host's match
    await t.as(sa).post(`${BASE}/HOST-001/results/${sub.body._id}/confirm`).expect(201);

    const done = await t.model('Match').findById(matchId).lean<any>();
    expect(done.status).toBe('confirmed');
    expect(done.eloChanges).toHaveLength(0);
    expect((await t.model('Room').findById(room._id).lean<any>()).status).toBe('completed');
    const prof = await t.model('PlayerProfile').findOne({ user: player.id }).lean<any>();
    expect(prof.elo).toBe(1000);
    expect(prof.casual.played).toBe(1);
    expect(prof.competitive.played).toBe(0);

    const players = await t.as(sa).get(`${BASE}/HOST-001/players`).expect(200);
    expect(players.body.items[0]).toMatchObject({ result: 'player_won', match: { status: 'confirmed' } });
    const act = await t.as(sa).get(`${BASE}/HOST-001/activity?limit=50`).expect(200);
    const types = act.body.items.map((a: any) => a.type);
    for (const ty of ['account.created', 'room.opened', 'player.joined', 'match.started', 'result.submitted', 'result.confirmed', 'admin.room_updated']) {
      expect(types).toContain(ty);
    }
    expect(JSON.stringify(act.body)).not.toContain('4321'); // in-game password never logged
    expect((await t.model('HostAccount').findOne({ code: 'HOST-001' }).lean<any>()).matchesPlayed).toBe(1);
  });

  it('rotates A → B → C after 8 hours each, keeps A rooms open, and survives a restart', async () => {
    const cur = await t.as(sa).get(`${BASE}/shift`).expect(200);
    expect(cur.body.group).toBe('B');
    const state = await t.model('HostShiftState').findOne({ key: 'global' }).lean<any>();
    expect(state.currentGroup).toBe('B');

    // A fresh service instance (as after a Render restart) reads the same persisted rotation.
    const fresh = new HostShiftService(t.model('HostShiftState') as any);
    expect((await fresh.current(new Date(anchor.getTime() + 8 * H + 5 * 60_000))).group).toBe('B');
    expect((await fresh.current(new Date(anchor.getTime() + 16 * H + 60_000))).group).toBe('C');
    expect((await fresh.current(new Date(anchor.getTime() + 24 * H + 60_000))).group).toBe('A');
    expect(computeShift({ anchorAt: anchor, shiftHours: 8 }, new Date(anchor.getTime() + 8 * H - 1)).group).toBe('A');

    const r = await hosts.tick(new Date(anchor.getTime() + 16 * H + 60_000));
    expect(r).toMatchObject({ group: 'C', rotated: true });
    expect(await hostRoom('HOST-033')).toBeTruthy();
    const again = await hosts.tick(new Date(anchor.getTime() + 16 * H + 120_000));
    expect(again).toMatchObject({ group: 'C', rotated: false, opened: 0 });
  });

  it('pause, resume and manual group start are audited; paused rotation opens nothing', async () => {
    const paused = await t.as(sa).post(`${BASE}/shift`, { action: 'pause' }).expect(201);
    expect(paused.body).toMatchObject({ paused: true });
    await t.as(sa).post(`${BASE}/shift`, { action: 'pause' }).expect(409);
    await t.model('Room').updateMany({ hostAccount: { $ne: null }, status: 'open' }, { $set: { status: 'cancelled' } });
    const r = await hosts.tick();
    expect(r.opened).toBe(0);
    const resumed = await t.as(sa).post(`${BASE}/shift`, { action: 'resume' }).expect(201);
    expect(resumed.body).toMatchObject({ paused: false, group: paused.body.group });
    const started = await t.as(sa).post(`${BASE}/shift`, { action: 'start_group', group: 'A' }).expect(201);
    expect(started.body.group).toBe('A');
    expect(await hostRoom('HOST-005')).toBeTruthy(); // start_group opens the group's rooms right away
    for (const a of ['host.shift_pause', 'host.shift_resume', 'host.shift_start_group']) {
      expect(await t.model('AuditLog').exists({ action: a })).toBeTruthy();
    }
  });

  it('empty host rooms expire with the platform setting and reopen on the next tick', async () => {
    const before = await hostRoom('HOST-006');
    expect(before.participantCount).toBe(1);
    expect(new Date(before.expiresAt).getTime() - new Date(before.createdAt).getTime()).toBeCloseTo(5 * H, -4);
    await t.app.get(RoomsService).expireNow(new Date(Date.now() + 6 * H));
    expect((await t.model('Room').findById(before._id).lean<any>()).status).toBe('cancelled');
    const h6 = await t.model('HostAccount').findOne({ code: 'HOST-006' }).lean<any>();
    expect(await t.model('HostActivity').exists({ host: h6._id, type: 'room.expired' })).toBeTruthy();
    await hosts.tick();
    const after = await hostRoom('HOST-006');
    expect(after).toBeTruthy();
    expect(String(after._id)).not.toBe(String(before._id));
  });

  it('deactivation suspends the account, closes only an empty room, stops automation, and is audited', async () => {
    const room = await hostRoom('HOST-007');
    const res = await t.as(sa).patch(`${BASE}/HOST-007/status`, { active: false, reason: 'Testing pause' }).expect(200);
    expect(res.body.active).toBe(false);
    expect(res.body.user.status).toBe('suspended');
    expect((await t.model('Room').findById(room._id).lean<any>()).status).toBe('cancelled');
    await hosts.tick();
    expect(await hostRoom('HOST-007')).toBeNull();
    await t.as(sa).post(`${BASE}/HOST-007/room/open`).expect(409);
    expect((await t.as(sa).get(`${BASE}?filter=inactive`).expect(200)).body.items.map((r: any) => r.code)).toEqual(['HOST-007']);
    expect(await t.model('AuditLog').exists({ action: 'host.deactivated' })).toBeTruthy();

    await t.as(sa).patch(`${BASE}/HOST-007/status`, { active: true }).expect(200);
    await t.as(sa).post(`${BASE}/HOST-007/room/open`).expect(201);
    expect(await hostRoom('HOST-007')).toBeTruthy();
  });

  it('profile and settings edits are validated and audited', async () => {
    await t.as(sa).patch(`${BASE}/HOST-008/profile`, { username: 'RealPlayer_1' }).expect(400);
    const ok = await t.as(sa).patch(`${BASE}/HOST-008/profile`, { username: 'OfficialHost_Kol', displayName: 'Kolkata Host', bio: 'Evening friendlies' }).expect(200);
    expect(ok.body.user.username).toBe('OfficialHost_Kol');
    expect(ok.body.displayName).toBe('Kolkata Host');
    await t.as(sa).patch(`${BASE}/HOST-009/profile`, { username: 'OfficialHost_Kol' }).expect(409);
    const s = await t.as(sa).patch(`${BASE}/HOST-008/settings`, { group: 'C', autoOpenRoom: false, roomTitle: 'Kolkata evening friendlies', platform: 'mobile' }).expect(200);
    expect(s.body).toMatchObject({ group: 'C', autoOpenRoom: false, roomTemplate: { title: 'Kolkata evening friendlies', platform: 'mobile' } });
    await t.as(sa).patch(`${BASE}/HOST-008/settings`, { group: 'D' }).expect(400);
    expect(await t.model('AuditLog').exists({ action: 'host.profile_updated' })).toBeTruthy();
    expect(await t.model('AuditLog').exists({ action: 'host.settings_updated' })).toBeTruthy();
  });

  it('host accounts stay out of search, leaderboards, player counts, friends and tournaments', async () => {
    expect((await t.as(player).get('/users/search?search=OfficialHost').expect(200)).body).toEqual([]);
    const board = await t.api().get('/api/v1/leaderboard?limit=100').expect(200);
    expect(JSON.stringify(board.body)).not.toContain('OfficialHost');
    await t.api().get('/api/v1/profiles/OfficialHost_001').expect(404);
    const hostUser = await t.model('User').findOne({ username: 'OfficialHost_002' }).lean<any>();
    await t.as(player).post(`/friends/requests/${hostUser._id}`).expect(404);
    const overview = await t.as(sa).get('/analytics/overview').expect(200);
    const realPlayers = await t.model('User').countDocuments({ role: 'player', isHost: { $ne: true } });
    expect(overview.body.totalPlayers).toBe(realPlayers);
    const adminUsers = await t.as(admin).get('/admin/users?limit=100').expect(200);
    expect(JSON.stringify(adminUsers.body)).not.toContain('OfficialHost');

    // A host account can never be entered into a tournament, even as a 2v2 partner.
    const COMPLETE = { fullName: 'Test Player', state: 'Kerala', platform: 'mobile', efootballId: 'EF-1', profileCompleted: true };
    const organizer = await t.register({ role: 'organizer', profile: COMPLETE });
    const tAdmin = await t.register({ role: 'admin', permissions: ['tournaments.manage'] });
    const entrant = await t.register({ profile: COMPLETE });
    const future = (h: number) => new Date(Date.now() + h * H).toISOString();
    const created = await t.as(organizer).post('/tournaments', {
      name: 'Duo Cup', platform: 'mobile', format: 'duo_knockout', maxParticipants: 8,
      registrationStart: new Date(Date.now() - 60_000).toISOString(), registrationDeadline: future(24), startDate: future(48), entryFee: 0, prizePool: 0,
    }).expect(201);
    await t.as(organizer).post(`/tournaments/${created.body._id}/submit`).expect(201);
    await t.as(tAdmin).post(`/tournaments/${created.body._id}/review`, { action: 'approve' }).expect(201);
    await t.as(entrant).post(`/tournaments/${created.body._id}/register`, { partnerUsername: 'OfficialHost_002' }).expect(404);
    expect(await t.model('TournamentRegistration').countDocuments({ tournament: created.body._id })).toBe(0);
  });
});
