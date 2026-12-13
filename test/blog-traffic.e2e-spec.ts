import { browserOf, classify, maskIp, osOf } from '../src/modules/traffic/traffic.module.js';
import { createTestApp, type TestUser } from './helpers.js';

const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148 Safari/604.1';

describe('Blog and site traffic (e2e)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let player: TestUser;
  let admin: TestUser;
  let superAdmin: TestUser;

  beforeAll(async () => {
    t = await createTestApp();
    player = await t.register();
    admin = await t.register({ role: 'admin', permissions: ['analytics.view'] });
    superAdmin = await t.register({ role: 'super_admin' });
  }, 120_000);

  afterAll(async () => {
    await t?.app.close();
  });

  it('sign-up can never create staff accounts', async () => {
    const base = { email: 'sneaky@example.com', username: 'sneaky_user', password: 'Sneaky-pass-2026' };
    await t.api().post('/api/v1/auth/register').send({ ...base, role: 'super_admin' }).expect(400);
    await t.api().post('/api/v1/auth/register').send({ ...base, permissions: ['users.manage'] }).expect(400);
    const ok = await t.api().post('/api/v1/auth/register').send(base).expect(201);
    expect(ok.body.user.role).toBe('player');
  });

  it('classifies traffic sources', () => {
    expect(classify('https://chatgpt.com/', 'chatgpt.com')).toMatchObject({ channel: 'AI assistants', source: 'ChatGPT' });
    expect(classify('https://www.google.co.in/')).toMatchObject({ channel: 'Search engines', source: 'Google' });
    expect(classify('https://www.bing.com/search?q=x')).toMatchObject({ channel: 'Search engines', source: 'Bing' });
    expect(classify('https://l.instagram.com/')).toMatchObject({ channel: 'Social', source: 'Instagram' });
    expect(classify('https://someblog.in/post')).toMatchObject({ channel: 'Referral', source: 'someblog.in' });
    expect(classify(undefined, 'newsletter', 'email')).toMatchObject({ channel: 'Campaigns', source: 'newsletter' });
    expect(classify(undefined)).toMatchObject({ channel: 'Direct' });
    expect(classify('https://site.app/x', undefined, undefined, 'site.app')).toMatchObject({ channel: 'Direct' });
  });

  it('masks IPs and detects OS and browser', () => {
    expect(maskIp('49.36.12.201')).toBe('49.36.12.xxx');
    expect(maskIp('49.36.12.201, 10.0.0.1')).toBe('49.36.12.xxx');
    expect(maskIp('::ffff:103.21.4.9')).toBe('103.21.4.xxx');
    expect(maskIp('2401:4900:1C2A:9f3e:1:2:3:4')).toBe('2401:4900:1c2a:xxxx');
    expect(maskIp('999.1.1.1')).toBeUndefined();
    expect(maskIp('not-an-ip')).toBeUndefined();
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
    const win = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 Edg/130.0';
    const and = 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0 Mobile Safari/537.36';
    expect([osOf(mac), browserOf(mac)]).toEqual(['macOS', 'Safari']);
    expect([osOf(win), browserOf(win)]).toEqual(['Windows', 'Edge']);
    expect([osOf(and), browserOf(and)]).toEqual(['Android', 'Samsung Internet']);
    expect([osOf(UA), browserOf(UA)]).toEqual(['iOS (iPhone)', 'Safari']);
  });

  it('collects visits, ignores bots, and only super admins see the report', async () => {
    const send = (body: object, ua = UA) => t.api().post('/api/v1/traffic/collect').set('user-agent', ua).send(body);
    await send({ visitorId: 'visitor-0001', sessionId: 'session-0001', path: '/blog/x', landing: true, newVisitor: true, referrer: 'https://www.perplexity.ai/', country: 'IN', city: 'Pune', ip: '49.36.12.201' }).expect(204);
    await send({ visitorId: 'visitor-0001', sessionId: 'session-0001', path: '/tournaments' }).expect(204);
    await send({ visitorId: 'visitor-0002', sessionId: 'session-0002', path: '/', landing: true }, 'Googlebot/2.1').expect(204);
    await send({ visitorId: 'bad', sessionId: 'session-0003', path: 'no-slash' }).expect(400);

    await t.as(player).get('/traffic/overview').expect(403);
    await t.as(admin).get('/traffic/overview').expect(403);
    const r = await t.as(superAdmin).get('/traffic/overview?days=7').expect(200);
    expect(r.body.totals).toMatchObject({ views: 2, visitors: 1, sessions: 1, newVisitors: 1 });
    expect(r.body.sources).toEqual([expect.objectContaining({ label: 'Perplexity', value: 1 })]);
    expect(r.body.cities[0]).toMatchObject({ label: 'Pune' });
    expect(r.body.blog.map((b: any) => b.label)).toEqual(['/blog/x']);
    expect(r.body.daily).toHaveLength(7);
    expect(r.body.oses[0]).toMatchObject({ label: 'iOS (iPhone)' });

    await t.as(admin).get('/traffic/recent').expect(403);
    const recent = await t.as(superAdmin).get('/traffic/recent?limit=10').expect(200);
    expect(recent.body).toHaveLength(1);
    expect(recent.body[0]).toMatchObject({ ipMasked: '49.36.12.xxx', os: 'iOS (iPhone)', browser: 'Safari', city: 'Pune', source: 'Perplexity', pageCount: 2, pages: ['/blog/x', '/tournaments'] });
    expect(JSON.stringify(recent.body)).not.toContain('49.36.12.201');
  });

  it('SEO: not connected without keys; keyword list is super admin only', async () => {
    await t.as(admin).get('/seo/status').expect(403);
    const st = await t.as(superAdmin).get('/seo/status').expect(200);
    expect(st.body.configured).toBe(false);
    await t.as(superAdmin).get('/seo/overview').expect(503);
    const k = await t.as(superAdmin).post('/seo/keywords', { keyword: '  eFootball   Tournament INDIA ' }).expect(201);
    expect(k.body.keyword).toBe('efootball tournament india');
    await t.as(superAdmin).post('/seo/keywords', { keyword: 'efootball tournament india' }).expect(409);
    expect((await t.as(superAdmin).get('/seo/keywords').expect(200)).body).toHaveLength(1);
    await t.as(superAdmin).delete(`/seo/keywords/${k.body._id}`).expect(200);
  });

  it('super admin writes, publishes, edits and deletes posts; drafts stay private', async () => {
    const post = {
      title: 'How to test a blog post',
      slug: 'how-to-test-a-blog-post',
      description: 'A description long enough to pass validation, describing the article for search engines.',
      keywords: ['eFootball test', 'eFootball test'],
      category: 'Guides',
      body: `## Intro\n\n${'Real words for the article body. '.repeat(10)}`,
      faq: [{ q: 'Is this a test?', a: 'Yes, it is a test.' }],
      status: 'draft',
    };
    await t.as(player).post('/blog/admin/posts', post).expect(403);
    await t.as(admin).post('/blog/admin/posts', post).expect(403);
    const created = await t.as(superAdmin).post('/blog/admin/posts', post).expect(201);
    expect(created.body.keywords).toEqual(['eFootball test']);
    await t.as(superAdmin).post('/blog/admin/posts', post).expect(409);
    await t.as(superAdmin).post('/blog/admin/posts', { ...post, slug: 'Bad Slug!' }).expect(400);

    await t.api().get(`/api/v1/blog/posts/${post.slug}`).expect(404);
    expect((await t.api().get('/api/v1/blog/posts').expect(200)).body).toHaveLength(0);

    const pub = await t.as(superAdmin).patch(`/blog/admin/posts/${created.body._id}`, { ...post, status: 'published', title: 'How to test a blog post properly' }).expect(200);
    expect(pub.body.publishedAt).toBeTruthy();
    const list = await t.api().get('/api/v1/blog/posts').expect(200);
    expect(list.body[0]).toMatchObject({ slug: post.slug, title: 'How to test a blog post properly' });
    expect(list.body[0].body).toBeUndefined();
    const one = await t.api().get(`/api/v1/blog/posts/${post.slug}`).expect(200);
    expect(one.body.faq).toHaveLength(1);

    const logs = await t.as(superAdmin).get('/super-admin/audit-logs?action=blog.published').expect(200);
    expect(logs.body.items).toHaveLength(1);

    await t.as(superAdmin).delete(`/blog/admin/posts/${created.body._id}`).expect(200);
    await t.api().get(`/api/v1/blog/posts/${post.slug}`).expect(404);
  });
});

describe('Super admin from environment (e2e)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;

  beforeAll(async () => {
    t = await createTestApp();
  }, 120_000);

  afterAll(async () => {
    await t?.app.close();
  });

  it('validates the environment values', async () => {
    const { readSuperAdminEnv } = await import('../src/modules/super-admin/super-admin-bootstrap.service.js');
    expect(readSuperAdminEnv({})).toBeNull();
    expect(() => readSuperAdminEnv({ SUPER_ADMIN_EMAIL: 'a@b.in' })).toThrow(/Missing/);
    expect(() => readSuperAdminEnv({ SUPER_ADMIN_EMAIL: 'a@b.in', SUPER_ADMIN_USERNAME: 'owner_1', SUPER_ADMIN_PASSWORD: 'Password123!' })).toThrow(/too easy/);
    expect(() => readSuperAdminEnv({ SUPER_ADMIN_EMAIL: 'a@b.in', SUPER_ADMIN_USERNAME: 'owner_1', SUPER_ADMIN_PASSWORD: 'short1' })).toThrow(/12-72/);
    expect(readSuperAdminEnv({ SUPER_ADMIN_EMAIL: ' A@B.in ', SUPER_ADMIN_USERNAME: 'owner_1', SUPER_ADMIN_PASSWORD: 'Blue-river-2026' })).toEqual({ email: 'a@b.in', username: 'owner_1', password: 'Blue-river-2026' });
  });

  it('keeps exactly one super admin, created and updated from the environment', async () => {
    const { SuperAdminBootstrapService } = await import('../src/modules/super-admin/super-admin-bootstrap.service.js');
    const svc = t.app.get(SuperAdminBootstrapService);
    const old = await t.register({ role: 'super_admin' });
    const player = await t.register();

    const creds = { email: 'owner@kickoff.test', username: 'env_owner', password: 'Blue-river-2026' };
    const first = await svc.sync(creds);
    expect(first).toMatchObject({ action: 'created', username: 'env_owner', removed: [old.username] });
    await t.as(old).get('/super-admin/admins').expect(401);

    const login = await t.api().post('/api/v1/auth/login').send({ identifier: 'env_owner', password: creds.password }).expect(200);
    expect(login.body.user.role).toBe('super_admin');

    expect(await svc.sync(creds)).toMatchObject({ action: 'unchanged', removed: [] });
    expect(await svc.sync({ ...creds, password: 'Green-hill-2027' })).toMatchObject({ action: 'updated' });
    await t.api().post('/api/v1/auth/login').send({ identifier: 'env_owner', password: creds.password }).expect(401);
    await t.api().post('/api/v1/auth/login').send({ identifier: 'env_owner', password: 'Green-hill-2027' }).expect(200);

    await expect(svc.sync({ ...creds, email: `${player.username}@test.local`, username: player.username })).rejects.toThrow(/already used by a player/);
  });
});
