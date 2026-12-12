import { createHmac } from 'node:crypto';
import { createTestApp, type TestUser } from './helpers.js';
import { RazorpayGateway } from '../src/modules/payments/razorpay.gateway.js';

const COMPLETE = { fullName: 'Test Player', state: 'Kerala', platform: 'mobile', efootballId: 'EF-1', profileCompleted: true };
const SECRET = 'test_key_secret_123';
const WEBHOOK_SECRET = 'whsec_test_123';

const future = (hours: number) => new Date(Date.now() + hours * 3600_000).toISOString();

describe('Tournaments, registrations and payments (e2e)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let organizer: TestUser;
  let admin: TestUser;
  let players: TestUser[];

  beforeAll(async () => {
    process.env.RAZORPAY_KEY_ID = 'rzp_test_dummy';
    process.env.RAZORPAY_KEY_SECRET = SECRET;
    process.env.RAZORPAY_WEBHOOK_SECRET = WEBHOOK_SECRET;
    t = await createTestApp();
    // Only the network call to Razorpay is stubbed; signature verification runs for real.
    const gw = t.app.get(RazorpayGateway);
    let n = 0;
    (gw as any).createOrder = async (amount: number, receipt: string) => ({ id: `order_TEST${++n}`, amount, currency: 'INR', receipt });
    (gw as any).refund = async () => ({ id: `rfnd_TEST${++n}`, status: 'processed' });
    organizer = await t.register({ role: 'organizer', profile: COMPLETE });
    admin = await t.register({ role: 'admin', permissions: ['tournaments.manage', 'refunds.manage', 'transactions.view'] });
    players = [];
    for (let i = 0; i < 8; i++) players.push(await t.register({ profile: { ...COMPLETE, elo: 1000 + i * 50 } }));
  }, 180_000);

  afterAll(async () => {
    await t?.app.close();
  });

  async function createLive(body: Record<string, unknown>) {
    const created = await t.as(organizer).post('/tournaments', {
      name: 'Kerala Cup', platform: 'mobile', format: 'knockout', maxParticipants: 16,
      registrationStart: new Date(Date.now() - 60_000).toISOString(), registrationDeadline: future(24), startDate: future(48),
      entryFee: 0, prizePool: 100000, ...body,
    }).expect(201);
    const submitted = await t.as(organizer).post(`/tournaments/${created.body._id}/submit`).expect(201);
    expect(submitted.body.status).toBe('pending_approval');
    await t.as(players[0]).post(`/tournaments/${created.body._id}/review`, { action: 'approve' }).expect(403);
    const approved = await t.as(admin).post(`/tournaments/${created.body._id}/review`, { action: 'approve' }).expect(201);
    expect(approved.body.status).toBe('registration_open');
    return created.body._id as string;
  }

  /** Play every open match: side with more ELO-seeded registration wins 2-1 (A wins). */
  async function playAll(tid: string) {
    for (let guard = 0; guard < 20; guard++) {
      const bracket = await t.api().get(`/api/v1/tournaments/${tid}/bracket`).expect(200);
      const open = bracket.body.matches.filter((m: any) => m.match && m.status === 'awaiting_result');
      if (!open.length) return bracket.body;
      for (const fm of open) {
        const match = await t.model('Match').findById(fm.match).lean() as any;
        const submitter = players.find((p) => String(match.sides[0].users[0]) === p.id)!;
        const opponent = players.find((p) => String(match.sides[1].users[0]) === p.id)!;
        const res = await t.as(submitter).post(`/matches/${fm.match}/results`, { scoreA: 2, scoreB: 1 }).expect(201);
        await t.as(opponent).post(`/results/${res.body._id}/confirm`).expect(201);
      }
    }
    throw new Error('tournament did not finish');
  }

  it('free knockout with 6 players: byes, progression, champion, achievements', async () => {
    const tid = await createLive({});
    const six = players.slice(0, 6);
    for (const p of six) await t.as(p).post(`/tournaments/${tid}/register`, {}).expect(201);
    await t.as(six[0]).post(`/tournaments/${tid}/register`, {}).expect(409); // duplicate
    const unprofiled = await t.register();
    await t.as(unprofiled).post(`/tournaments/${tid}/register`, {}).expect(400);

    await t.as(players[7]).post(`/tournaments/${tid}/start`).expect(403);
    await t.as(organizer).post(`/tournaments/${tid}/close-registration`).expect(201);
    await t.as(organizer).post(`/tournaments/${tid}/start`).expect(201);
    await t.as(organizer).post(`/tournaments/${tid}/start`).expect(409);

    const bracket = await t.api().get(`/api/v1/tournaments/${tid}/bracket`).expect(200);
    expect(bracket.body.rounds.map((r: any) => r.name)).toEqual(['Quarter-finals', 'Semi-finals', 'Final']);
    expect(bracket.body.matches.filter((m: any) => m.isBye)).toHaveLength(2);

    await playAll(tid);
    const done = await t.api().get(`/api/v1/tournaments/${tid}`).expect(200);
    expect(done.body.status).toBe('completed');
    expect(done.body.finalStandings[0].placement).toBe(1);
    const champUserId = String(done.body.winner.user);
    const champProfile = await t.model('PlayerProfile').findOne({ user: champUserId }).lean() as any;
    expect(champProfile.tournamentsWon).toBe(1);
    expect(champProfile.achievements[0].verified).toBe(true);
  });

  it('group stage then knockout with 8 players', async () => {
    const tid = await createLive({ name: 'Group Cup', format: 'group_knockout', groupSize: 4, advancePerGroup: 2 });
    for (const p of players) await t.as(p).post(`/tournaments/${tid}/register`, {}).expect(201);
    await t.as(organizer).post(`/tournaments/${tid}/close-registration`).expect(201);
    await t.as(organizer).post(`/tournaments/${tid}/start`).expect(201);
    const final = await playAll(tid);
    expect(Object.keys(final.standings)).toEqual(['A', 'B']);
    expect(final.matches.filter((m: any) => m.stage === 'group')).toHaveLength(12);
    expect(final.matches.filter((m: any) => m.stage === 'knockout')).toHaveLength(3);
    const done = await t.api().get(`/api/v1/tournaments/${tid}`).expect(200);
    expect(done.body.status).toBe('completed');
  });

  it('paid registration: order -> signature verify -> confirmed; webhook idempotent; refund', async () => {
    const tid = await createLive({ name: 'Paid Cup', entryFee: 5000 });
    const p = players[0];
    const reg = await t.as(p).post(`/tournaments/${tid}/register`, {}).expect(201);
    expect(reg.body.registration.status).toBe('pending_payment');
    const { orderId, amount } = reg.body.payment;
    expect(amount).toBe(5000);

    // Forged signature is rejected and does not confirm.
    await t.as(p).post('/payments/verify', { orderId, paymentId: 'pay_FAKE1', signature: 'a'.repeat(64) }).expect(400);
    let tour = await t.api().get(`/api/v1/tournaments/${tid}`).expect(200);
    expect(tour.body.registeredCount).toBe(0);

    const signature = createHmac('sha256', SECRET).update(`${orderId}|pay_REAL1`).digest('hex');
    const verified = await t.as(p).post('/payments/verify', { orderId, paymentId: 'pay_REAL1', signature }).expect(200);
    expect(verified.body.status).toBe('paid');
    expect(verified.body.registration.status).toBe('confirmed');

    // Webhook for the same payment, delivered twice, must not double count.
    const payload = { event: 'payment.captured', payload: { payment: { entity: { id: 'pay_REAL1', order_id: orderId, amount: 5000, method: 'upi' } } } };
    const raw = JSON.stringify(payload);
    const sig = createHmac('sha256', WEBHOOK_SECRET).update(raw).digest('hex');
    for (let i = 0; i < 2; i++) {
      await t.api().post('/api/v1/payments/webhook').set('Content-Type', 'application/json')
        .set('x-razorpay-signature', sig).set('x-razorpay-event-id', 'evt_1').send(raw).expect(200);
    }
    await t.api().post('/api/v1/payments/webhook').set('Content-Type', 'application/json')
      .set('x-razorpay-signature', 'bad').send(raw).expect(401);
    tour = await t.api().get(`/api/v1/tournaments/${tid}`).expect(200);
    expect(tour.body.registeredCount).toBe(1);

    const history = await t.as(p).get('/payments/history').expect(200);
    const tx = history.body.items[0];
    expect(tx.commissionAmount).toBe(500); // 10% default commission

    await t.as(p).post(`/registrations/${reg.body.registration._id}/withdraw`).expect(201);
    const refunds = await t.as(admin).get('/payments/admin/refunds?status=requested').expect(200);
    const refund = refunds.body.items.find((r: any) => String(r.transaction._id) === String(tx._id));
    expect(refund.amount).toBe(5000);
    await t.as(p).post(`/payments/admin/refunds/${refund._id}/review`, { action: 'approve' }).expect(403);
    await t.as(admin).post(`/payments/admin/refunds/${refund._id}/review`, { action: 'approve' }).expect(201);
    const receipt = await t.as(p).get(`/payments/${tx._id}`).expect(200);
    expect(receipt.body.status).toBe('refunded');
    expect(receipt.body.registration.status).toBe('refunded');
  });
});
