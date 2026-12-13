import { createTestApp, type TestUser } from './helpers.js';

describe('Customer support (e2e)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let player: TestUser;
  let other: TestUser;
  let admin: TestUser;
  let superAdmin: TestUser;

  beforeAll(async () => {
    t = await createTestApp();
    player = await t.register();
    other = await t.register();
    admin = await t.register({ role: 'admin', permissions: ['users.manage'] });
    superAdmin = await t.register({ role: 'super_admin' });
  }, 120_000);

  afterAll(async () => {
    await t?.app.close();
  });

  it('a player opens a request, the super admin replies, the player sees it', async () => {
    await t.as(player).post('/support/tickets').send({ subject: 'Hi', category: 'payment', message: 'short' }).expect(400);
    await t.as(player).post('/support/tickets').send({ subject: 'Refund', category: 'payment', message: 'My entry fee was charged twice.', role: 'x' }).expect(400);
    const created = await t.as(player).post('/support/tickets').send({ subject: 'Charged twice', category: 'payment', message: 'My entry fee was charged twice for the cup.' }).expect(201);
    const id = created.body._id;
    expect(created.body).toMatchObject({ status: 'open', messages: [expect.objectContaining({ body: 'My entry fee was charged twice for the cup.', staff: false })] });

    // Nobody else can read it, and only the super admin sees the inbox.
    await t.as(other).get(`/support/tickets/${id}`).expect(404);
    await t.as(other).post(`/support/tickets/${id}/messages`).send({ message: 'hi' }).expect(404);
    await t.as(player).get('/support/admin/tickets').expect(403);
    await t.as(admin).get('/support/admin/tickets').expect(403);
    await t.as(superAdmin).post('/support/tickets').send({ subject: 'Test it', category: 'other', message: 'Super admins answer, not ask.' }).expect(403);

    const inbox = await t.as(superAdmin).get('/support/admin/tickets').expect(200);
    expect(inbox.body.items).toHaveLength(1);
    expect(inbox.body.items[0]).toMatchObject({ subject: 'Charged twice', unreadForStaff: true, user: expect.objectContaining({ username: player.username }) });
    expect(inbox.body.counts).toMatchObject({ open: 1, unread: 1 });

    const opened = await t.as(superAdmin).get(`/support/admin/tickets/${id}`).expect(200);
    expect(opened.body.unreadForStaff).toBe(false);

    await t.as(superAdmin).post(`/support/admin/tickets/${id}/messages`).send({ message: 'Sorry about that, the extra charge is refunded.' }).expect(201);
    expect((await t.as(player).get('/support/tickets/unread').expect(200)).body.count).toBe(1);
    const notes = await t.as(player).get('/notifications').expect(200);
    expect(JSON.stringify(notes.body)).toContain(`/app/support/${id}`);

    const mine = await t.as(player).get('/support/tickets').expect(200);
    expect(mine.body[0]).toMatchObject({ status: 'answered', unreadForUser: true, lastMessage: expect.objectContaining({ staff: true }) });
    const thread = await t.as(player).get(`/support/tickets/${id}`).expect(200);
    expect(thread.body.messages).toHaveLength(2);
    expect(thread.body.messages[1]).toMatchObject({ staff: true, author: expect.objectContaining({ username: superAdmin.username }) });
    expect((await t.as(player).get('/support/tickets/unread').expect(200)).body.count).toBe(0);

    // Player follows up: back to open for the team.
    const follow = await t.as(player).post(`/support/tickets/${id}/messages`).send({ message: 'Thanks! When will it arrive?' }).expect(201);
    expect(follow.body.status).toBe('open');

    // Closed requests cannot be replied to.
    await t.as(superAdmin).patch(`/support/admin/tickets/${id}`).send({ status: 'closed' }).expect(200);
    await t.as(player).post(`/support/tickets/${id}/messages`).send({ message: 'One more thing' }).expect(409);

    const audit = await t.as(superAdmin).get('/super-admin/audit-logs?limit=50').expect(200);
    const actions = JSON.stringify(audit.body);
    expect(actions).toContain('support.replied');
    expect(actions).toContain('support.closed');
  });

  it('limits how many open requests one user can have', async () => {
    for (let n = 0; n < 5; n++) {
      await t.as(other).post('/support/tickets').send({ subject: `Question ${n}`, category: 'other', message: 'A question about the platform.' }).expect(201);
    }
    await t.as(other).post('/support/tickets').send({ subject: 'Question 6', category: 'other', message: 'A question about the platform.' }).expect(409);
  });
});
