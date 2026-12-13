import { createTestApp, type TestUser } from './helpers.js';

describe('Rooms, match results and ELO (e2e)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let alice: TestUser;
  let bob: TestUser;
  let carol: TestUser;
  let dave: TestUser;

  beforeAll(async () => {
    t = await createTestApp();
    alice = await t.register();
    bob = await t.register();
    carol = await t.register();
    // Free player for the match tests: one room at a time, and carol/bob are still seated in earlier rooms.
    dave = await t.register();
  }, 120_000);

  afterAll(async () => {
    await t?.app.close();
  });

  it('private rooms are hidden from discovery and require invite/code', async () => {
    const created = await t.as(alice).post('/rooms', {
      title: 'Secret scrim', matchType: 'friendly', platform: 'mobile', visibility: 'private',
      gameRoomId: 'R-111', gameRoomPassword: 'pw1',
    }).expect(201);
    expect(created.body.inviteCode).toBeTruthy();
    const list = await t.api().get('/api/v1/rooms').expect(200);
    expect(list.body.items.find((r: any) => r._id === created.body._id)).toBeUndefined();
    await t.as(bob).get(`/rooms/${created.body._id}`).expect(404);
    await t.as(bob).post(`/rooms/${created.body._id}/join`, {}).expect(404);
    const viaCode = await t.as(bob).get(`/rooms/${created.body._id}?code=${created.body.inviteCode}`).expect(200);
    expect(viaCode.body.gameRoomPassword).toBeUndefined(); // credentials only after joining
    const joined = await t.as(bob).post(`/rooms/${created.body._id}/join`, { code: created.body.inviteCode }).expect(201);
    expect(joined.body.gameRoomPassword).toBe('pw1');
    expect(joined.body.status).toBe('full');
  });

  it('prevents duplicate joins and over-filling under concurrency', async () => {
    const room = await t.as(alice).post('/rooms', { title: 'Open ranked', matchType: 'ranked', platform: 'ps5', visibility: 'public' }).expect(201);
    const [r1, r2] = await Promise.all([
      t.as(bob).post(`/rooms/${room.body._id}/join`),
      t.as(carol).post(`/rooms/${room.body._id}/join`),
    ]);
    const codes = [r1.status, r2.status].sort();
    expect(codes).toEqual([201, 409]);
    const again = await t.as(bob).post(`/rooms/${room.body._id}/join`);
    expect(again.status).toBe(409);
    const detail = await t.as(alice).get(`/rooms/${room.body._id}`).expect(200);
    expect(detail.body.participantCount).toBe(2);
    expect(detail.body.participants).toHaveLength(2);
  });

  it('ranked match: submit -> confirm updates competitive stats and ELO; duplicates blocked', async () => {
    const room = await t.as(alice).post('/rooms', { title: 'Ranked 1v1', matchType: 'ranked', platform: 'ps5', visibility: 'public' }).expect(201);
    await t.as(dave).post(`/rooms/${room.body._id}/join`).expect(201);
    await t.as(dave).post(`/rooms/${room.body._id}/start`).expect(403);
    const started = await t.as(alice).post(`/rooms/${room.body._id}/start`).expect(201);
    const matchId = started.body.matchId;

    await t.as(bob).post(`/matches/${matchId}/results`, { scoreA: 1, scoreB: 0 }).expect(403);
    const submitted = await t.as(alice).post(`/matches/${matchId}/results`, { scoreA: 3, scoreB: 1 }).expect(201);
    await t.as(dave).post(`/matches/${matchId}/results`, { scoreA: 0, scoreB: 5 }).expect(409);
    await t.as(alice).post(`/results/${submitted.body._id}/confirm`).expect(403); // submitter cannot self-confirm
    await t.as(dave).post(`/results/${submitted.body._id}/confirm`).expect(201);
    await t.as(dave).post(`/results/${submitted.body._id}/confirm`).expect(409);

    const match = await t.as(alice).get(`/matches/${matchId}`).expect(200);
    expect(match.body.status).toBe('confirmed');
    expect(match.body.winnerSide).toBe(0);

    const a = await t.as(alice).get('/profiles/me').expect(200);
    const c = await t.as(dave).get('/profiles/me').expect(200);
    expect(a.body.competitive.wins).toBe(1);
    expect(c.body.competitive.losses).toBe(1);
    expect(a.body.elo).toBe(1016);
    expect(c.body.elo).toBe(984);
    expect(a.body.casual.played).toBe(0);

    const roomAfter = await t.as(alice).get(`/rooms/${room.body._id}`).expect(200);
    expect(roomAfter.body.status).toBe('completed');

    const board = await t.api().get('/api/v1/leaderboard?scope=overall').expect(200);
    expect(board.body.items[0].username).toBe(alice.username);
    const weekly = await t.api().get('/api/v1/leaderboard?scope=weekly').expect(200);
    expect(weekly.body.items[0].eloGain).toBe(16);
  });

  it('casual match does not change ELO; dispute -> admin resolve', async () => {
    const admin = await t.register({ role: 'admin', permissions: ['disputes.resolve'] });
    const room = await t.as(bob).post('/rooms', { title: 'Friendly', matchType: 'friendly', platform: 'mobile', visibility: 'public' }).expect(201);
    await t.as(dave).post(`/rooms/${room.body._id}/join`).expect(201);
    const { body: { matchId } } = await t.as(bob).post(`/rooms/${room.body._id}/start`).expect(201);
    const sub = await t.as(bob).post(`/matches/${matchId}/results`, { scoreA: 2, scoreB: 2 }).expect(201);
    await t.as(dave).post(`/results/${sub.body._id}/dispute`, { reason: 'I scored a late winner' }).expect(201);
    await t.as(bob).post(`/results/${sub.body._id}/resolve`, { action: 'confirm' }).expect(403);
    const queue = await t.as(admin).get('/admin/disputes').expect(200);
    expect(queue.body.items.some((r: any) => r._id === sub.body._id)).toBe(true);
    await t.as(admin).post(`/results/${sub.body._id}/resolve`, { action: 'confirm', scoreA: 2, scoreB: 3, note: 'Video evidence' }).expect(201);
    const c = await t.as(dave).get('/profiles/me').expect(200);
    expect(c.body.casual.wins).toBe(1);
    expect(c.body.elo).toBe(984); // unchanged by casual match
  });

  it('enforces role guards', async () => {
    await t.as(alice).get('/admin/disputes').expect(403);
    const adminNoPerm = await t.register({ role: 'admin', permissions: [] });
    await t.as(adminNoPerm).get('/admin/disputes').expect(403);
    const superAdmin = await t.register({ role: 'super_admin' });
    await t.as(superAdmin).get('/admin/disputes').expect(200);
  });
});
