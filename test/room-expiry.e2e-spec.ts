import { RoomsService } from '../src/modules/rooms/rooms.service.js';
import { createTestApp, type TestUser } from './helpers.js';

describe('Room open window and join alerts (e2e)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let host: TestUser;
  let guest: TestUser;

  beforeAll(async () => {
    t = await createTestApp();
    host = await t.register();
    guest = await t.register();
  }, 120_000);

  afterAll(async () => {
    await t?.app.close();
  });

  it('rooms get a 5-hour open window and only empty rooms close when it ends', async () => {
    const before = Date.now();
    const empty = await t.as(host).post('/rooms', { title: 'Free room A', matchType: 'friendly', platform: 'mobile', visibility: 'public' }).expect(201);
    const joined = await t.as(host).post('/rooms', { title: 'Free room B', matchType: 'friendly', platform: 'mobile', visibility: 'public' }).expect(201);
    const expires = new Date(empty.body.expiresAt).getTime();
    expect(expires - before).toBeGreaterThanOrEqual(5 * 3_600_000 - 5_000);
    expect(expires - before).toBeLessThanOrEqual(5 * 3_600_000 + 5_000);

    // Someone joins room B: the host is notified (and emailed when SMTP is set up).
    await t.as(guest).post(`/rooms/${joined.body._id}/join`).expect(201);
    const notes = await t.as(host).get('/notifications').expect(200);
    expect(JSON.stringify(notes.body)).toContain(`${guest.username} joined`);

    // Nothing closes before the window ends.
    const rooms = t.app.get(RoomsService);
    expect(await rooms.expireNow(new Date())).toBe(0);

    // Six hours later only the empty room closes.
    await rooms.expireNow(new Date(Date.now() + 6 * 3_600_000));
    const a = await t.as(host).get(`/rooms/${empty.body._id}`).expect(200);
    const b = await t.as(host).get(`/rooms/${joined.body._id}`).expect(200);
    expect(a.body.status).toBe('cancelled');
    expect(b.body.status).toBe('full');
  });
});
