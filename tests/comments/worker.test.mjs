import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { decision, queue, display } from '../../scripts/comments/moderate.mjs';

let mf, db, worker, pollWorker, cleanup, env, key, publicKey;
let calls = 0,
  verification = true,
  aiCalls = 0;
const nativeFetch = globalThis.fetch;
const origin = 'https://chikanoza.com';
const adminOrigin = 'https://comments-admin.chikanoza.com';
const topic = 'post-16-10-2026';
const secret = 'test-only-rate-secret-never-used-in-production-1234';
before(async () => {
  const options = {
    entryPoints: ['workers/comments/src/index.js'],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    write: false,
    loader: { '.html': 'text', '.txt': 'text', '.css': 'text' },
  };
  const result = await build(options);
  const pollBundle = await build({
    ...options,
    plugins: [
      {
        name: 'published-poll-fixture',
        setup(builder) {
          builder.onLoad({ filter: /posts\.generated\.json$/ }, () => ({
            loader: 'json',
            contents: JSON.stringify({ posts: [{ postId: 'new-year-sleep-2026' }] }),
          }));
        },
      },
    ],
  });
  pollWorker = (
    await import('data:text/javascript;base64,' + Buffer.from(pollBundle.outputFiles[0].text).toString('base64'))
  ).default;
  const code = result.outputFiles[0].text;
  const module = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  worker = module.default;
  cleanup = module.cleanup;
  mf = new Miniflare(
    convertV4MiniflareOptions({
      name: 'comments',
      modules: true,
      script: code,
      compatibilityDate: '2026-10-16',
      d1Databases: ['DB'],
      bindings: { PUBLIC_ORIGIN: origin, ADMIN_ORIGIN: adminOrigin, COMMENTS_WRITES_ENABLED: 'false' },
    })
  );
  db = await mf.getD1Database('DB');
  await db.exec(await readFile('workers/comments/migrations/0001_comments.sql', 'utf8'));
  await db.exec(await readFile('workers/comments/migrations/0002_local_moderation.sql', 'utf8'));
  await db.exec(await readFile('workers/comments/migrations/0003_poll_votes.sql', 'utf8'));
  const pair = await generateKeyPair('RS256');
  key = pair.privateKey;
  publicKey = await exportJWK(pair.publicKey);
  publicKey.kid = 'local-test';
  publicKey.alg = 'RS256';
  globalThis.fetch = async (url, options) => {
    const href = String(url instanceof Request ? url.url : url);
    if (href.includes('/cdn-cgi/access/certs')) return Response.json({ keys: [publicKey] });
    if (href === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
      calls++;
      const data = JSON.parse(options.body);
      assert.match(data.idempotency_key, /^[0-9a-f-]{36}$/);
      if (verification === 'timeout') throw new DOMException('Fixture timeout', 'TimeoutError');
      return Response.json(
        typeof verification === 'object'
          ? verification
          : { success: verification, hostname: 'chikanoza.com', action: 'comment' }
      );
    }
    throw new Error('Unexpected external network request');
  };
});
beforeEach(async () => {
  await db.exec('DELETE FROM poll_votes');
  await db.exec(
    'DELETE FROM submission_keys;\nDELETE FROM comments;\nDELETE FROM counters;\nDELETE FROM settings;\nDELETE FROM translation_leases;\nDELETE FROM translation_budget;'
  );
  calls = 0;
  aiCalls = 0;
  verification = true;
  env = {
    DB: db,
    PUBLIC_ORIGIN: origin,
    ADMIN_ORIGIN: adminOrigin,
    RATE_SECRET: secret,
    TURNSTILE_SECRET: 'test-only',
    COMMENTS_WRITES_ENABLED: 'true',
    COMMENTS_TRANSLATION_ENABLED: 'true',
    ACCESS_TEAM_DOMAIN: 'fixture.cloudflareaccess.com',
    ACCESS_AUD: 'fixture-audience',
    ADMIN_EMAIL: 'owner@example.invalid',
    AI: {
      run: async () => {
        aiCalls++;
        return { translated_text: 'Hello, friend!' };
      },
    },
  };
});
after(async () => {
  globalThis.fetch = nativeFetch;
  await mf?.dispose();
});
function payload(overrides = {}) {
  return {
    postId: topic,
    authorName: 'Test Guest',
    body: 'Привет, товарищ!',
    submissionKey: crypto.randomUUID(),
    turnstileToken: 'test-only',
    ...overrides,
  };
}
async function request(path, method = 'GET', data, headers = {}, host = origin, target = worker) {
  const response = await target.fetch(
    new Request(host + path, {
      method,
      headers: {
        'CF-Connecting-IP': '192.0.2.5',
        ...(method === 'GET' ? {} : { Origin: host, 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    }),
    env
  );
  return { status: response.status, data: await response.json(), headers: response.headers };
}
const send = (data = payload(), headers) => request('/api/comments/v1/comments', 'POST', data, headers);
const pollPath = '/api/comments/v1/polls/new-year-sleep-2026';
const poll = (cookie = '', choice, headers = {}) =>
  request(
    pollPath,
    choice ? 'POST' : 'GET',
    choice ? { choice, turnstileToken: crypto.randomUUID() } : undefined,
    { Cookie: cookie, ...headers },
    origin,
    pollWorker
  );
const pollIdentity = async () => {
  const result = await poll();
  assert.equal(result.status, 200);
  const cookie = result.headers.get('set-cookie');
  assert.match(cookie, /Secure; HttpOnly; SameSite=Strict/);
  return cookie.split(';')[0];
};
const pollOk = { success: true, hostname: 'chikanoza.com', action: 'new_year_poll' };

test('Poll: two browsers on the same Wi-Fi count independently, even after a language or address change', async () => {
  verification = pollOk;
  const first = await pollIdentity();
  const second = await pollIdentity();
  assert.notEqual(first, second);
  assert.deepEqual((await poll(first, 'sleep')).data, { counts: [1, 0, 0], choice: 'sleep' });
  assert.deepEqual((await poll(second, 'party')).data, { counts: [1, 0, 1], choice: 'party' });
  const again = await poll(first, 'midnight', { 'CF-Connecting-IP': '192.0.2.77', 'Accept-Language': 'en' });
  assert.deepEqual(again.data, { counts: [1, 0, 1], choice: 'sleep' });
  assert.deepEqual((await poll(first)).data, again.data);
  assert.equal((await poll(second)).data.choice, 'party');
});

test('Poll: a draft is not addressable before publication', async () => {
  const { posts } = JSON.parse(await readFile('workers/comments/posts.generated.json', 'utf8'));
  const published = posts.some((post) => post.postId === 'new-year-sleep-2026');
  assert.equal((await request(pollPath)).status, published ? 200 : 404);
  if (!published) assert.equal((await request(pollPath, 'POST', {})).status, 404);
});

test('Poll: an expired identity cannot cast a vote', async (t) => {
  const cookie = await pollIdentity();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 366 * 86400000 });
  verification = pollOk;
  assert.equal((await poll(cookie, 'party')).status, 403);
  assert.equal(calls, 0);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM poll_votes').first()).n, 0);
});

test('Poll: simultaneous retries preserve the first accepted choice', async () => {
  verification = pollOk;
  const cookie = await pollIdentity();
  const two = await Promise.all([poll(cookie, 'sleep'), poll(cookie, 'party')]);
  assert.deepEqual(
    two.map((r) => r.status),
    [200, 200]
  );
  assert.equal(two[0].data.choice, two[1].data.choice);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM poll_votes').first()).n, 1);
});

test('Poll: reject missing or altered identities, another origin, invalid choices and other challenge actions', async () => {
  const cookie = await pollIdentity();
  assert.equal((await poll('', 'sleep')).status, 403);
  assert.equal((await poll(cookie + 'invalid', 'sleep')).status, 403);
  assert.equal((await poll(cookie, 'sleep', { Origin: 'https://example.org' })).status, 403);
  assert.equal((await poll(cookie, 'unknown')).status, 400);
  assert.equal(calls, 0);
  assert.equal((await poll(cookie, 'sleep')).status, 403);
  verification = { ...pollOk, hostname: 'example.org' };
  assert.equal((await poll(cookie, 'sleep')).status, 403);
  verification = false;
  assert.equal((await poll(cookie, 'sleep')).status, 403);
  verification = 'timeout';
  assert.equal((await poll(cookie, 'sleep')).status, 503);
  assert.deepEqual((await poll(cookie)).data, { counts: [0, 0, 0], choice: null });
});

test('Poll: IP quota restricts bursts, not a second device, and does not share the comment quota', async () => {
  verification = pollOk;
  const cookie = await pollIdentity();
  const now = Date.now();
  const bucket = Math.floor(now / 60000);
  const originalNow = Date.now;
  try {
    Date.now = () => now;
    for (let i = 0; i < 10; i++) assert.equal((await poll(cookie, 'sleep')).status, 200);
    const second = await pollIdentity();
    assert.equal((await poll(second, 'party')).status, 429);
    Date.now = () => (bucket + 1) * 60000;
    assert.equal((await poll(second, 'party')).status, 200);
    verification = true;
    assert.equal((await send()).status, 202);
  } finally {
    Date.now = originalNow;
  }
});
async function seed(status = 'approved', body = 'Привет, товарищ!', created = Date.now()) {
  const id = crypto.randomUUID();
  await db
    .prepare('INSERT INTO comments(id,post_id,author_name,body,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
    .bind(id, topic, 'Guest', body, status, created, created)
    .run();
  return id;
}
async function jwt(claims = {}, expiry = '1h') {
  return new SignJWT({ email: 'owner@example.invalid', ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'local-test' })
    .setIssuer('https://fixture.cloudflareaccess.com')
    .setAudience('fixture-audience')
    .setIssuedAt()
    .setExpirationTime(expiry)
    .sign(key);
}
async function adminSession() {
  const token = await jwt();
  const headers = { 'Cf-Access-Jwt-Assertion': token };
  const session = await request('/api/session', 'GET', undefined, headers, adminOrigin);
  assert.equal(session.status, 200);
  return { ...headers, 'X-CSRF-Token': session.data.csrfToken };
}

test('C01 accepts pending and never exposes it publicly', async () => {
  const response = await send();
  assert.equal(response.status, 202);
  assert.equal(calls, 1);
  const list = await request('/api/comments/v1/comments?postId=' + topic);
  assert.deepEqual(list.data.items, []);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM comments').first()).n, 1);
});
test('C02 saved retry succeeds even when a fresh bot check would fail', async () => {
  const data = payload();
  assert.equal((await send(data)).status, 202);
  verification = false;
  assert.equal((await send(data)).status, 202);
  assert.equal(calls, 1);
});
test('C03 concurrent submission keys produce exactly one comment and quota increment', async () => {
  const data = payload();
  const responses = await Promise.all(Array.from({ length: 10 }, () => send(data)));
  assert.ok(responses.some((r) => r.status === 202));
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM comments').first()).n, 1);
  assert.equal((await db.prepare("SELECT value FROM counters WHERE key LIKE 'global:%'").first()).value, 1);
});
test('C04 same key cannot change text, name or post', async () => {
  const data = payload();
  await send(data);
  for (const change of [
    { body: 'Different text' },
    { authorName: 'Other Name' },
    { postId: 'server-ms-sql-2026-08-18' },
  ])
    assert.equal((await send({ ...data, ...change })).status, 409);
});
test('C05 enforces Unicode length, byte size, schema and content type', async () => {
  assert.equal((await send(payload({ body: '😀'.repeat(3001) }))).status, 400);
  assert.equal((await send(payload({ body: 'x'.repeat(17000) }))).status, 413);
  assert.equal((await send({ ...payload(), status: 'approved' })).status, 400);
  assert.equal((await send(payload({ authorName: 'A\nB' }))).status, 400);
  assert.equal((await send(payload(), { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal(calls, 0);
});
test('C06 hostile markup remains literal data', async () => {
  const text = '<img src=x onerror=alert(1)> SELECT DROP TABLE comments';
  await seed('approved', text);
  const r = await request('/api/comments/v1/comments?postId=' + topic);
  assert.equal(r.data.items[0].body, text);
  assert.equal(r.headers.get('content-type'), 'application/json; charset=utf-8');
});
test('C07 rejects failed bot checks and hostile origins', async () => {
  verification = false;
  assert.equal((await send()).status, 403);
  assert.equal((await send(payload(), { Origin: 'https://evil.invalid' })).status, 403);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM comments').first()).n, 0);
});
test('C08 fixed IP window rejects the sixth attempt', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await send()).status, 202);
  assert.equal((await send()).status, 429);
});

test('C07 rejects a verified token for another hostname/action and provider timeout', async () => {
  for (const result of [
    { success: true, hostname: 'other.invalid', action: 'comment' },
    { success: true, hostname: 'chikanoza.com', action: 'another-action' },
    'timeout',
  ]) {
    verification = result;
    assert.equal((await send()).status, result === 'timeout' ? 503 : 403);
  }
  assert.equal((await send(payload({ turnstileToken: '' }))).status, 403);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM comments').first()).n, 0);
});

test('C08 daily global limit refuses admission with no partial row', async () => {
  await db
    .prepare('INSERT INTO counters(key,value,expires_at) VALUES(?,500,?)')
    .bind('global:' + Math.floor(Date.now() / 86400000), Date.now() + 86400000)
    .run();
  assert.equal((await send()).status, 429);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM comments').first()).n, 0);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM submission_keys').first()).n, 0);
});
test('C08 queue SQL trigger refuses concurrent overshoot', async () => {
  const now = Date.now();
  await db
    .prepare(
      "WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<499) INSERT INTO comments(id,post_id,author_name,body,created_at,updated_at) SELECT 'seed-'||x,?,'Guest','valid',?,? FROM n"
    )
    .bind(topic, now, now)
    .run();
  const responses = await Promise.all([send(), send(), send()]);
  assert.equal(responses.filter((r) => r.status === 202).length, 1);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM comments').first()).n, 500);
});
test('C09 stable pagination and foreign cursor rejection', async () => {
  const now = Date.now();
  for (let i = 0; i < 25; i++) await seed('approved', 'Hello world', now + i);
  const a = await request('/api/comments/v1/comments?postId=' + topic);
  assert.equal(a.data.items.length, 20);
  const b = await request('/api/comments/v1/comments?postId=' + topic + '&cursor=' + a.data.nextCursor);
  assert.equal(b.data.items.length, 5);
  assert.equal(new Set([...a.data.items, ...b.data.items].map((x) => x.id)).size, 25);
  assert.equal(
    (await request('/api/comments/v1/comments?postId=server-ms-sql-2026-08-18&cursor=' + a.data.nextCursor)).status,
    400
  );
});
test('C10 verified moderator approves, hides and records atomic audit', async () => {
  const id = await seed('pending');
  const headers = await adminSession();
  const path = '/api/comments/' + id + '/moderate';
  assert.equal(
    (await request(path, 'POST', { action: 'approve', expectedVersion: 1 }, headers, adminOrigin)).status,
    200
  );
  assert.equal((await request(path, 'POST', { action: 'hide', expectedVersion: 1 }, headers, adminOrigin)).status, 409);
  assert.equal((await request(path, 'POST', { action: 'hide', expectedVersion: 2 }, headers, adminOrigin)).status, 200);
  assert.equal((await request('/api/comments/v1/comments?postId=' + topic)).data.items.length, 0);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM moderation_events').first()).n, 2);
});
test('C11 denies unauthenticated, wrong owner, forged token and CSRF', async () => {
  assert.equal((await request('/api/session', 'GET', undefined, {}, adminOrigin)).status, 401);
  assert.equal(
    (await request('/api/session', 'GET', undefined, { 'Cf-Access-Jwt-Assertion': 'forged' }, adminOrigin)).status,
    403
  );
  assert.equal(
    (
      await request(
        '/api/session',
        'GET',
        undefined,
        { 'Cf-Access-Jwt-Assertion': await jwt({ email: 'other@example.invalid' }) },
        adminOrigin
      )
    ).status,
    403
  );
  const headers = await adminSession();
  assert.equal(
    (
      await request(
        '/api/settings',
        'PUT',
        { closed: true },
        { ...headers, Origin: 'https://evil.invalid' },
        adminOrigin
      )
    ).status,
    403
  );
  assert.equal(
    (
      await request(
        '/api/settings',
        'PUT',
        { closed: true },
        { 'Cf-Access-Jwt-Assertion': headers['Cf-Access-Jwt-Assertion'] },
        adminOrigin
      )
    ).status,
    403
  );
  assert.equal((await request('/api/session', 'GET', undefined, headers, 'https://other.workers.dev')).status, 403);
});
test('C12 closed write gate preserves reading', async () => {
  await seed();
  env.COMMENTS_WRITES_ENABLED = 'false';
  assert.equal((await send()).status, 409);
  const result = await request('/api/comments/v1/comments?postId=' + topic);
  assert.equal(result.status, 200);
  assert.equal(result.data.submissionEnabled, false);
  assert.equal(result.data.items.length, 1);
});
test('L01 real manifest groups translations into one stable topic', async () => {
  const m = JSON.parse(await readFile('workers/comments/posts.generated.json', 'utf8'));
  const identities = JSON.parse(await readFile('src/data/post-identities.json', 'utf8'));
  for (const id of new Set(Object.values(identities)))
    assert.ok(
      m.posts.some((post) => post.postId === id),
      id
    );
  for (const id of ['server-ms-sql-2026-08-18', 'november-2026', 'gravity-rulebook-2026-11-27', 'christmas-2026']) {
    const pair = m.posts.find((p) => p.postId === id);
    assert.ok(pair?.variants.ru && pair.variants.en, id);
    assert.notEqual(pair.variants.ru.canonicalPath, pair.variants.en.canonicalPath);
  }
  assert.equal(new Set(m.posts.map((p) => p.postId)).size, m.posts.length);
});

test('C11 rejects expired JWT and a signed token for another application', async () => {
  const token = await jwt();
  env.ACCESS_AUD = 'another-application';
  assert.equal(
    (await request('/api/session', 'GET', undefined, { 'Cf-Access-Jwt-Assertion': token }, adminOrigin)).status,
    403
  );
  env.ACCESS_AUD = 'fixture-audience';
  assert.equal(
    (await request('/api/session', 'GET', undefined, { 'Cf-Access-Jwt-Assertion': await jwt({}, '-1h') }, adminOrigin))
      .status,
    403
  );
});

test('Local decisions change the shared feed and journal together, never twice', async () => {
  const id = await seed('pending');
  const list = () => request('/api/comments/v1/comments?postId=' + topic);
  const pending = await db.prepare(queue('pending')).first();
  assert.equal(pending.id, id);
  assert.equal((await list()).data.items.length, 0);
  for (const [action, state] of [
    ['reject', 'rejected'],
    ['requeue', 'pending'],
    ['approve', 'approved'],
    ['hide', 'hidden'],
    ['restore', 'approved'],
  ]) {
    const row = await db.prepare('SELECT * FROM comments WHERE id=?').bind(id).first();
    const sql = decision(row, action);
    assert.ok(await db.prepare(sql).first());
    assert.equal(await db.prepare(sql).first(), null);
    assert.equal((await list()).data.items.length, state === 'approved' ? 1 : 0);
    assert.equal((await db.prepare(queue(state)).first()).version, row.version + 1);
  }
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM moderation_events WHERE actor='owner-pc'").first('n'), 5);
  assert.throws(() => decision({ ...pending, id: "' OR 1=1" }, 'approve'));
  assert.throws(() => decision(pending, 'restore'));
  assert.throws(() => queue('unknown'));
  assert.equal(display('a\u001b[31mb\ncd'), 'ab cd');
});

test('Production has no admin origin and applies edge limits before D1', async () => {
  delete env.ADMIN_ORIGIN;
  assert.equal((await request('/api/session', 'GET', undefined, {}, adminOrigin)).status, 403);
  env.EDGE_LIMIT_REQUIRED = 'true';
  const path = '/api/comments/v1/comments?postId=' + topic;
  assert.equal((await request(path)).status, 503);
  env.READ_LIMIT = { limit: async ({ key }) => ({ success: key.length === 0 }) };
  env.WRITE_LIMIT = env.READ_LIMIT;
  assert.equal((await request(path)).status, 429);
  assert.equal((await request(path, 'POST', {})).status, 429);
  env.READ_LIMIT = { limit: async () => ({ success: true }) };
  assert.equal((await request(path)).status, 200);
});

test('A launch pilot accepts only the chosen discussion with a valid Turnstile result', async () => {
  env.COMMENTS_WRITES_ENABLED = 'pilot:christmas-2026';
  const pilot = { postId: 'christmas-2026' };
  assert.equal((await send()).status, 409);
  assert.equal((await request('/api/comments/v1/comments?postId=' + topic)).data.submissionEnabled, false);
  assert.equal((await request('/api/comments/v1/comments?postId=' + pilot.postId)).data.submissionEnabled, true);
  verification = false;
  assert.equal((await send(payload(pilot))).status, 403);
  verification = true;
  assert.equal((await send(payload(pilot))).status, 202);
});

test('P01 warm local D1 GET p95 with ten concurrent readers', async () => {
  await seed();
  const path = '/api/comments/v1/comments?postId=' + topic;
  await request(path);
  const timings = [];
  for (let batch = 0; batch < 5; batch++) {
    await Promise.all(
      Array.from({ length: 10 }, async () => {
        const start = performance.now();
        const result = await request(path);
        assert.equal(result.status, 200);
        assert.equal(result.data.items.length, 1);
        timings.push(performance.now() - start);
      })
    );
  }
  timings.sort((a, b) => a - b);
  const p95 = timings[Math.ceil(timings.length * 0.95) - 1];
  console.log(
    `P01 local loopback D1: n=${timings.length}, concurrency=10, p95=${p95.toFixed(1)}ms, max=${timings.at(-1).toFixed(1)}ms, errors=0`
  );
  assert.ok(p95 < 800, `Local p95 ${p95}ms exceeds target`);
});
test('T01 translation is cached and original is retained', async () => {
  const id = await seed();
  const data = { postId: topic, commentIds: [id], targetLocale: 'en' };
  const a = await request('/api/comments/v1/translations', 'POST', data);
  assert.equal(a.data.items[0].status, 'translated');
  assert.equal(aiCalls, 1);
  const b = await request('/api/comments/v1/translations', 'POST', data);
  assert.equal(b.data.items[0].text, 'Hello, friend!');
  assert.equal(aiCalls, 1);
  assert.equal((await db.prepare('SELECT body FROM comments WHERE id=?').bind(id).first()).body, 'Привет, товарищ!');
});
test('T02 concurrent translations hold one provider lease', async () => {
  const id = await seed();
  env.AI.run = async () => {
    aiCalls++;
    await new Promise((resolve) => setTimeout(resolve, 100));
    return { translated_text: 'Hello' };
  };
  const data = { postId: topic, commentIds: [id], targetLocale: 'en' };
  const results = await Promise.all([
    request('/api/comments/v1/translations', 'POST', data),
    request('/api/comments/v1/translations', 'POST', data),
  ]);
  assert.equal(aiCalls, 1);
  assert.ok(results.some((r) => r.data.items[0].status === 'translated'));
});
test('T03 hidden comment does not expose a cached translation', async () => {
  const id = await seed();
  const data = { postId: topic, commentIds: [id], targetLocale: 'en' };
  await request('/api/comments/v1/translations', 'POST', data);
  await db.prepare("UPDATE comments SET status='hidden' WHERE id=?").bind(id).run();
  const result = await request('/api/comments/v1/translations', 'POST', data);
  assert.equal(result.data.items[0].status, 'unavailable');
  assert.equal(result.data.items[0].text, undefined);
});
test('T03 hide during inference suppresses its result', async () => {
  const id = await seed();
  env.AI.run = async () => {
    await db.prepare("UPDATE comments SET status='hidden' WHERE id=?").bind(id).run();
    return { translated_text: 'Secret result' };
  };
  const r = await request('/api/comments/v1/translations', 'POST', {
    postId: topic,
    commentIds: [id],
    targetLocale: 'en',
  });
  assert.equal(r.data.items[0].text, undefined);
});
test('T04 no pending translation or arbitrary text proxy', async () => {
  const id = await seed('pending');
  assert.equal(
    (await request('/api/comments/v1/translations', 'POST', { postId: topic, commentIds: [id], targetLocale: 'en' }))
      .data.items[0].status,
    'unavailable'
  );
  assert.equal(
    (
      await request('/api/comments/v1/translations', 'POST', {
        postId: topic,
        commentIds: [id],
        targetLocale: 'en',
        text: 'private',
      })
    ).status,
    400
  );
  assert.equal(aiCalls, 0);
});
test('T05 exhausted budget returns originals and no provider call', async () => {
  const id = await seed();
  await db
    .prepare('INSERT INTO translation_budget(day,calls,characters) VALUES(?,100,100000)')
    .bind(Math.floor(Date.now() / 86400000))
    .run();
  const r = await request('/api/comments/v1/translations', 'POST', {
    postId: topic,
    commentIds: [id],
    targetLocale: 'en',
  });
  assert.equal(r.data.items[0].status, 'unavailable');
  assert.equal(aiCalls, 0);
  assert.equal((await request('/api/comments/v1/comments?postId=' + topic)).data.items.length, 1);
});
test('O01 cleanup removes expired pending and derived records only', async () => {
  const old = Date.now() - 31 * 86400000;
  await seed('pending', 'Expired', old);
  await seed('approved', 'Keep forever', old);
  await cleanup(env);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM comments').first()).n, 1);
});
test('runtime bundle executes on actual workerd and rejects admin access', async () => {
  const result = await mf.dispatchFetch(origin + '/api/comments/v1/comments?postId=' + topic);
  assert.equal(result.status, 200);
  assert.equal((await result.json()).items.length, 0);
  assert.equal((await mf.dispatchFetch(adminOrigin + '/api/session')).status, 503);
});

test('C02 expired submission key can be reused without replacing the earlier comment', async () => {
  const data = payload();
  assert.equal((await send(data)).status, 202);
  await db
    .prepare('UPDATE submission_keys SET expires_at=?')
    .bind(Date.now() - 1)
    .run();
  assert.equal((await send({ ...data, body: 'A new submission after expiry' })).status, 202);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM comments').first()).n, 2);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM submission_keys').first()).n, 1);
});

test('C05 unknown topic, honeypot and malformed Unicode never call Siteverify', async () => {
  assert.equal((await send(payload({ postId: 'not-published' }))).status, 404);
  assert.equal((await send(payload({ website: 'spam.invalid' }))).status, 400);
  assert.equal((await send(payload({ body: 'invalid\ud800surrogate' }))).status, 400);
  assert.equal(calls, 0);
});

test('C05 byte limit cancels a streamed body with no Content-Length', async () => {
  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(10000).fill(32));
      controller.enqueue(new Uint8Array(7000).fill(32));
    },
    cancel() {
      cancelled = true;
    },
  });
  const input = new Request(origin + '/api/comments/v1/comments', {
    method: 'POST',
    duplex: 'half',
    body: stream,
    headers: { Origin: origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.5' },
  });
  assert.equal(input.headers.has('content-length'), false);
  assert.equal((await worker.fetch(input, env)).status, 413);
  assert.equal(cancelled, true);
  assert.equal(calls, 0);
});

test('C08 alternate IPv6 spellings in one /64 share the same quota', async () => {
  for (let i = 0; i < 5; i++)
    assert.equal(
      (
        await send(payload(), {
          'CF-Connecting-IP': i % 2 ? '2001:db8:1:2::5' : '2001:0db8:0001:0002:0000:0000:0000:0006',
        })
      ).status,
      202
    );
  assert.equal((await send(payload(), { 'CF-Connecting-IP': '2001:db8:1:2::ffff' })).status, 429);
});

test('C08 concurrent independent IPs cannot overrun the daily global budget', async () => {
  await db
    .prepare('INSERT INTO counters(key,value,expires_at) VALUES(?,499,?)')
    .bind('global:' + Math.floor(Date.now() / 86400000), Date.now() + 86400000)
    .run();
  const results = await Promise.all([10, 11, 12].map((n) => send(payload(), { 'CF-Connecting-IP': '192.0.2.' + n })));
  assert.equal(results.filter((r) => r.status === 202).length, 1);
  assert.equal(results.filter((r) => r.status === 429).length, 2);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM comments').first()).n, 1);
  assert.equal((await db.prepare("SELECT value FROM counters WHERE key LIKE 'global:%'").first()).value, 500);
});

test('C10 all moderation transitions are versioned and repeated actions do not duplicate audit', async () => {
  const id = await seed('pending');
  const headers = await adminSession();
  const path = '/api/comments/' + id + '/moderate';
  assert.equal(
    (await request(path, 'POST', { action: 'restore', expectedVersion: 1 }, headers, adminOrigin)).status,
    409
  );
  const actions = ['reject', 'requeue', 'approve', 'hide', 'restore'];
  for (const [index, action] of actions.entries()) {
    const response = await request(path, 'POST', { action, expectedVersion: index + 1 }, headers, adminOrigin);
    assert.equal(response.status, 200);
    assert.equal(response.data.version, index + 2);
  }
  assert.equal(
    (await request(path, 'POST', { action: 'restore', expectedVersion: 5 }, headers, adminOrigin)).status,
    200
  );
  const events = await db
    .prepare('SELECT action,actor FROM moderation_events WHERE comment_id=? ORDER BY created_at,id')
    .bind(id)
    .all();
  assert.equal(events.results.length, 5);
  assert.deepEqual(new Set(events.results.map((x) => x.action)), new Set(actions));
  assert.ok(events.results.every((x) => x.actor === 'owner@example.invalid'));
});

test('C12 global and per-post closures are independent and cannot bypass the environment gate', async () => {
  await seed();
  const headers = await adminSession();
  const settings = (data) => request('/api/settings', 'PUT', data, headers, adminOrigin);
  assert.equal((await settings({ postId: topic, closed: true })).status, 200);
  assert.equal((await send()).status, 409);
  assert.equal((await settings({ closed: true })).status, 200);
  assert.equal((await settings({ postId: topic, closed: false })).status, 200);
  assert.equal((await send()).status, 409);
  assert.equal((await settings({ closed: false })).status, 200);
  assert.equal((await send()).status, 202);
  env.COMMENTS_WRITES_ENABLED = 'false';
  assert.equal((await settings({ closed: false })).status, 200);
  assert.equal((await send()).status, 409);
  assert.equal((await request('/api/comments/v1/comments?postId=' + topic)).data.items.length, 1);
});

test('T02 an expired lease is reclaimed and the old owner cannot overwrite its result', async () => {
  const id = await seed();
  let enter, release;
  const entered = new Promise((resolve) => {
    enter = resolve;
  });
  const waiting = new Promise((resolve) => {
    release = resolve;
  });
  env.AI.run = async () => {
    aiCalls++;
    if (aiCalls === 1) {
      enter();
      await waiting;
      return { translated_text: 'Stale owner result' };
    }
    return { translated_text: 'New owner result' };
  };
  const data = { postId: topic, commentIds: [id], targetLocale: 'en' };
  const first = request('/api/comments/v1/translations', 'POST', data);
  await entered;
  let second;
  try {
    await db
      .prepare('UPDATE translation_leases SET expires_at=?')
      .bind(Date.now() - 1)
      .run();
    second = await request('/api/comments/v1/translations', 'POST', data);
  } finally {
    release();
  }
  assert.equal(second.data.items[0].text, 'New owner result');
  assert.equal((await first).data.items[0].status, 'unavailable');
  assert.equal(
    (await db.prepare('SELECT translated_text FROM comment_translations').first()).translated_text,
    'New owner result'
  );
  assert.equal(aiCalls, 2);
});

test('T05 empty, malformed and oversized provider results are not cached', async () => {
  for (const result of [
    { translated_text: '' },
    { wrong: 'shape' },
    { translated_text: 42 },
    { translated_text: 'x'.repeat(12001) },
  ]) {
    const id = await seed();
    env.AI.run = async () => result;
    const response = await request('/api/comments/v1/translations', 'POST', {
      postId: topic,
      commentIds: [id],
      targetLocale: 'en',
    });
    assert.equal(response.data.items[0].status, 'unavailable');
  }
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM comment_translations').first()).n, 0);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM translation_leases').first()).n, 0);
});

test(
  'T05 provider timeout releases lease, preserves original and ignores late inference',
  { timeout: 15000 },
  async () => {
    const id = await seed();
    let release;
    env.AI.run = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    const response = await request('/api/comments/v1/translations', 'POST', {
      postId: topic,
      commentIds: [id],
      targetLocale: 'en',
    });
    release({ translated_text: 'Late result' });
    assert.equal(response.data.items[0].status, 'unavailable');
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM translation_leases').first()).n, 0);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM comment_translations').first()).n, 0);
    assert.equal((await request('/api/comments/v1/comments?postId=' + topic)).data.items[0].body, 'Привет, товарищ!');
  }
);

test('T05 provider quota stops new inference while cached translations remain readable', async () => {
  const cached = await seed();
  const translate = (id) =>
    request('/api/comments/v1/translations', 'POST', { postId: topic, commentIds: [id], targetLocale: 'en' });
  await translate(cached);
  env.AI.run = async () => {
    aiCalls++;
    throw new Error('429 quota exceeded');
  };
  assert.equal((await translate(await seed())).data.items[0].status, 'unavailable');
  assert.equal((await translate(await seed())).data.items[0].status, 'unavailable');
  assert.equal(aiCalls, 2);
  assert.equal((await translate(cached)).data.items[0].text, 'Hello, friend!');
  assert.equal(aiCalls, 2);
});

test('T01 translation flag disables new inference but preserves originals and prior cache', async () => {
  const id = await seed();
  const translate = (id) =>
    request('/api/comments/v1/translations', 'POST', { postId: topic, commentIds: [id], targetLocale: 'en' });
  await translate(id);
  env.COMMENTS_TRANSLATION_ENABLED = 'false';
  assert.equal((await translate(id)).data.items[0].text, 'Hello, friend!');
  assert.equal((await translate(await seed())).data.items[0].status, 'unavailable');
  assert.equal(aiCalls, 1);
});

test('O01 expiry cascades derived records while keeping approved and hidden content', async () => {
  const now = Date.now(),
    old = now - 31 * 86400000;
  const expired = await seed('rejected', 'Old rejected message', old);
  await seed('hidden', 'Keep hidden', old);
  await seed('approved', 'Keep approved', old);
  await db
    .prepare('INSERT INTO submission_keys VALUES(?,?,?,?)')
    .bind('fixture-key', 'fixture-hash', expired, now + 10000)
    .run();
  await db
    .prepare('INSERT INTO comment_translations VALUES(?,?,?,?,?,?)')
    .bind(expired, 'fixture-hash', 'en', 'fixture', 'Old translation', old)
    .run();
  await db
    .prepare('INSERT INTO moderation_events VALUES(?,?,?,?,?,?,?)')
    .bind(crypto.randomUUID(), expired, 'reject', 'pending', 'rejected', 'owner@example.invalid', old)
    .run();
  await cleanup(env);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM comments').first()).n, 2);
  for (const table of ['submission_keys', 'comment_translations', 'moderation_events'])
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM ' + table).first()).n, 0);
});

test('O05 unexpected errors never log dependency text, visitors, tokens or IPs', async () => {
  const logs = [];
  const original = console.error;
  console.error = (value) => logs.push(value);
  env.DB = {
    prepare() {
      throw new Error('DO-NOT-LOG visitor-name 192.0.2.5 jwt-secret');
    },
  };
  try {
    assert.equal((await request('/api/comments/v1/comments?postId=' + topic)).status, 503);
  } finally {
    console.error = original;
  }
  assert.equal(logs.length, 1);
  const record = JSON.parse(logs[0]);
  assert.deepEqual(Object.keys(record).sort(), ['code', 'requestId']);
  assert.equal(record.code, 'SERVICE_UNAVAILABLE');
  assert.doesNotMatch(logs.join(''), /DO-NOT-LOG|visitor-name|192\.0\.2\.5|jwt-secret/);
});
