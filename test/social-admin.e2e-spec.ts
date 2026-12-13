import { createTestApp, type TestUser } from './helpers.js';

describe('Social, moderation and staff controls (e2e)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let a: TestUser;
  let b: TestUser;
  let admin: TestUser;
  let superAdmin: TestUser;

  beforeAll(async () => {
    t = await createTestApp();
    a = await t.register();
    b = await t.register();
    admin = await t.register({ role: 'admin', permissions: ['users.manage', 'organizers.manage', 'community.moderate', 'analytics.view'] });
    superAdmin = await t.register({ role: 'super_admin' });
  }, 120_000);

  afterAll(async () => {
    await t?.app.close();
  });

  it('friend requests: send, duplicate blocked, accept, list; follow counts', async () => {
    const req = await t.as(a).post(`/friends/requests/${b.id}`).expect(201);
    await t.as(a).post(`/friends/requests/${b.id}`).expect(409);
    await t.as(a).post(`/friends/${req.body._id}/accept`).expect(404); // only recipient may accept
    await t.as(b).post(`/friends/${req.body._id}/accept`).expect(201);
    const friends = await t.as(a).get('/friends').expect(200);
    expect(friends.body).toHaveLength(1);
    await t.as(a).post(`/friends/follow/${b.id}`).expect(201);
    await t.as(a).post(`/friends/follow/${b.id}`).expect(409);
    const prof = await t.as(a).get(`/profiles/${b.username}`).expect(200);
    expect(prof.body.followersCount).toBe(1);
    expect(prof.body.viewer).toMatchObject({ isFollowing: true, friendship: 'friends' });
    const notes = await t.as(b).get('/notifications').expect(200);
    expect(notes.body.items.map((n: any) => n.type)).toEqual(expect.arrayContaining(['friend_request', 'new_follower']));
  });

  it('community: post, like once, comment, edit-ownership, report, moderate', async () => {
    const post = await t.as(a).post('/community/posts', { category: 'looking_for_match', content: 'Anyone for ranked on PS5 tonight?' }).expect(201);
    await t.as(b).post(`/community/posts/${post.body._id}/like`).expect(201);
    await t.as(b).post(`/community/posts/${post.body._id}/like`).expect(409);
    await t.as(b).post(`/community/posts/${post.body._id}/comments`, { content: "I'm in" }).expect(201);
    await t.as(b).patch(`/community/posts/${post.body._id}`, { content: 'hacked' }).expect(403);
    const feed = await t.as(b).get('/community/posts').expect(200);
    const item = feed.body.items.find((p: any) => p._id === post.body._id);
    expect(item).toMatchObject({ likesCount: 1, commentsCount: 1, likedByMe: true });

    await t.as(b).post('/reports', { targetType: 'post', targetId: post.body._id, reason: 'spam' }).expect(201);
    await t.as(b).post('/reports', { targetType: 'post', targetId: post.body._id, reason: 'spam' }).expect(409);
    await t.as(a).get('/reports').expect(403);
    const reports = await t.as(admin).get('/reports').expect(200);
    expect(reports.body.items[0].target.content).toContain('ranked');
    await t.as(admin).post(`/community/posts/${post.body._id}/moderate`, { hidden: true, reason: 'Test' }).expect(201);
    await t.as(admin).post(`/reports/${reports.body.items[0]._id}/review`, { status: 'actioned', actionTaken: 'Post hidden' }).expect(201);
    const after = await t.api().get('/api/v1/community/posts').expect(200);
    expect(after.body.items.find((p: any) => p._id === post.body._id)).toBeUndefined();
  });

  it('organizer application -> admin approval upgrades role', async () => {
    await t.as(a).post('/organizer/applications', {
      organizationName: 'Kochi Esports', experience: 'Ran 12 eFootball LAN cups in Kochi since 2022.', contactPhone: '9876543210',
    }).expect(201);
    await t.as(a).post('/organizer/applications', {
      organizationName: 'Kochi Esports', experience: 'Ran 12 eFootball LAN cups in Kochi since 2022.', contactPhone: '9876543210',
    }).expect(409);
    await t.as(a).get('/organizer/dashboard').expect(403);
    const apps = await t.as(admin).get('/organizer/applications').expect(200);
    await t.as(admin).post(`/organizer/applications/${apps.body.items[0]._id}/review`, { action: 'approve' }).expect(201);
    // Role is re-read from DB on each request, so it applies immediately.
    const dash = await t.as(a).get('/organizer/dashboard').expect(200);
    expect(dash.body.totals.tournaments).toBe(0);
  });

  it('admin suspends a player (sessions revoked, access blocked) but cannot touch peers', async () => {
    const victim = await t.register();
    await t.as(admin).post(`/admin/users/${victim.id}/status`, { status: 'suspended', reason: 'Toxic chat', days: 3 }).expect(201);
    await t.as(victim).get('/profiles/me').expect(403);
    await t.api().post('/api/v1/auth/login').send({ identifier: victim.username, password: 'password123' }).expect(403);
    await t.as(admin).post(`/admin/users/${victim.id}/status`, { status: 'active' }).expect(201);
    await t.api().post('/api/v1/auth/login').send({ identifier: victim.username, password: 'password123' }).expect(200);

    const otherAdmin = await t.register({ role: 'admin', permissions: ['users.manage'] });
    await t.as(admin).post(`/admin/users/${otherAdmin.id}/status`, { status: 'banned', reason: 'nope' }).expect(403);
    await t.as(admin).post(`/admin/users/${superAdmin.id}/status`, { status: 'banned', reason: 'nope' }).expect(403);
  });

  it('super admin manages admins, permissions, settings and sees audit logs', async () => {
    await t.as(admin).get('/super-admin/admins').expect(403);
    const created = await t.as(superAdmin).post('/super-admin/admins', {
      email: 'mod@test.local', username: 'mod_one', password: 'StrongPass123', permissions: ['community.moderate'],
    }).expect(201);
    await t.as(superAdmin).patch(`/super-admin/admins/${created.body.id}/permissions`, { permissions: ['community.moderate', 'refunds.manage'] }).expect(200);
    await t.as(superAdmin).patch('/settings', { commissionPercent: 12 }).expect(200);
    await t.as(admin).patch('/settings', { commissionPercent: 0 }).expect(403);
    const logs = await t.as(superAdmin).get('/super-admin/audit-logs?severity=critical').expect(200);
    const actions = logs.body.items.map((l: any) => l.action);
    expect(actions).toEqual(expect.arrayContaining(['admin.created', 'admin.permissions_changed', 'settings.updated']));
    const health = await t.as(superAdmin).get('/super-admin/health').expect(200);
    expect(health.body.database.status).toBe('up');
    const overview = await t.as(admin).get('/analytics/overview').expect(200);
    expect(overview.body.totalPlayers).toBeGreaterThan(0);
    const ts = await t.as(admin).get('/analytics/timeseries?days=7').expect(200);
    expect(ts.body).toHaveLength(7);
  });

  it('maintenance mode blocks player writes but not reads, staff or sign-in', async () => {
    await t.as(superAdmin).patch('/settings', { maintenanceMode: true, maintenanceMessage: 'Back soon' }).expect(200);
    try {
      const blocked = await t.as(a).post('/community/posts', { content: 'hello during maintenance', category: 'general' }).expect(503);
      expect(blocked.body.message).toBe('Back soon');
      await t.as(a).get('/rooms').expect(200);
      await t.as(superAdmin).patch('/settings', { maintenanceMessage: 'Still working' }).expect(200);
      const pub = await t.as(a).get('/settings/public').expect(200);
      expect(pub.body.maintenanceMode).toBe(true);
    } finally {
      await t.as(superAdmin).patch('/settings', { maintenanceMode: false }).expect(200);
    }
    await t.as(a).post('/community/posts', { content: 'hello after maintenance', category: 'general' }).expect(201);
  });

  it('staff match listing requires the disputes permission', async () => {
    await t.as(a).get('/matches/admin/all').expect(403);
    await t.as(admin).get('/matches/admin/all').expect(403);
    const res = await t.as(superAdmin).get('/matches/admin/all?limit=5').expect(200);
    expect(Array.isArray(res.body.items)).toBe(true);
  });

  it('staff accounts are not players: cannot play and are hidden from player lists', async () => {
    await t.as(superAdmin).post('/rooms', { title: 'Staff room', matchType: 'ranked', platform: 'ps5', visibility: 'public' }).expect(403);
    await t.as(admin).post('/rooms', { title: 'Staff room', matchType: 'ranked', platform: 'ps5', visibility: 'public' }).expect(403);
    await t.as(admin).post(`/friends/follow/${a.id}`).expect(403);
    const room = await t.as(a).post('/rooms', { title: 'Player room', matchType: 'friendly', platform: 'ps5', visibility: 'public' }).expect(201);
    await t.as(admin).post(`/rooms/${room.body._id}/join`, {}).expect(403);
    const dir = await t.api().get('/api/v1/profiles?limit=100').expect(200);
    const names = dir.body.items.map((p: any) => p.username);
    expect(names).not.toContain(admin.username);
    expect(names).not.toContain(superAdmin.username);
    await t.api().get(`/api/v1/profiles/${superAdmin.username}`).expect(404);
  });
});

