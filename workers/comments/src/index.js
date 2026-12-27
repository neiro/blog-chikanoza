import { createRemoteJWKSet, jwtVerify, SignJWT } from 'jose';
import manifest from '../posts.generated.json';
import adminHtml from './admin.html';
import adminScript from './admin.txt';
import adminStyle from './admin.css';

const DAY = 86400000;
const PREFIX = '/api/comments/v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MODEL = '@cf/meta/m2m100-1.2b';
const PROVIDER = MODEL + ':v1';
const POSTS = new Map(manifest.posts.map((post) => [post.postId, post]));
const jwks = new Map();
class Failure extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
function fail(status, code) {
  throw new Failure(status, code);
}
const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extra,
    },
  });
const size = (text) => Array.from(text).length;
const encode = (bytes) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
async function digest(text) {
  return encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));
}
async function hmac(secret, text) {
  if (!secret || secret.length < 32) fail(503, 'NOT_CONFIGURED');
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return encode(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text))));
}
async function body(request, fields) {
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') fail(415, 'JSON_REQUIRED');
  const reader = request.body?.getReader();
  if (!reader) fail(400, 'VALIDATION_ERROR');
  let length = 0;
  const chunks = [];
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    length += chunk.value.length;
    if (length > 16384) {
      await reader.cancel();
      fail(413, 'BODY_TOO_LARGE');
    }
    chunks.push(chunk.value);
  }
  let data;
  try {
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const c of chunks) {
      bytes.set(c, offset);
      offset += c.length;
    }
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    fail(400, 'VALIDATION_ERROR');
  }
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    Object.keys(data).some((key) => !fields.includes(key))
  )
    fail(400, 'VALIDATION_ERROR');
  return data;
}
function requireOrigin(request, expected) {
  if (request.headers.get('origin') !== expected) fail(403, 'ORIGIN_DENIED');
}
function post(id) {
  if (typeof id !== 'string' || !POSTS.has(id)) fail(404, 'POST_NOT_FOUND');
  return POSTS.get(id);
}
function normalized(value, min, max, name = false) {
  if (typeof value !== 'string') fail(400, 'VALIDATION_ERROR');
  const text = value.trim().replaceAll('\r\n', '\n');
  if (
    !text.isWellFormed() ||
    size(text) < min ||
    size(text) > max ||
    Array.from(text).some((character) => {
      const point = character.codePointAt(0);
      return point === 127 || (point < 32 && ![9, 10, 13].includes(point));
    }) ||
    (name && /[\n\r\t]/.test(text))
  )
    fail(400, 'VALIDATION_ERROR');
  return text;
}
function cursor(value, topic) {
  if (!value) return null;
  try {
    const decoded = JSON.parse(atob(value.replaceAll('-', '+').replaceAll('_', '/')));
    if (decoded.p !== topic || !Number.isSafeInteger(decoded.t) || decoded.t < 0 || !UUID.test(decoded.id))
      throw new Error();
    return decoded;
  } catch {
    fail(400, 'INVALID_CURSOR');
  }
}
const makeCursor = (row, topic) =>
  encode(new TextEncoder().encode(JSON.stringify({ p: topic, t: row.created_at, id: row.id })));
function canWrite(env, id) {
  const gate = env.COMMENTS_WRITES_ENABLED;
  return Boolean(env.TURNSTILE_SECRET) && (gate === 'true' || gate === 'pilot:' + id);
}
function closed(env, id) {
  return env.DB.prepare("SELECT 1 FROM settings WHERE key IN ('writes', ?) AND value='closed' LIMIT 1").bind(
    'closed:' + id
  );
}
async function open(env, id) {
  return canWrite(env, id) && !(await closed(env, id).first());
}
function address(request) {
  const ip = request.headers.get('CF-Connecting-IP');
  if (!ip) fail(503, 'CLIENT_ADDRESS_UNAVAILABLE');
  if (!ip.includes(':')) {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) fail(400, 'CLIENT_ADDRESS_INVALID');
    return ip;
  }
  // Expand compressed IPv6 before selecting the /64, so alternate spellings share a quota.
  const parts = ip.toLowerCase().split('::');
  if (parts.length > 2 || !/^[0-9a-f:]+$/.test(ip)) fail(400, 'CLIENT_ADDRESS_INVALID');
  const left = parts[0] ? parts[0].split(':') : [];
  const right = parts[1] ? parts[1].split(':') : [];
  const expanded = parts.length === 2 ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  if (expanded.length !== 8 || expanded.some((x) => x.length > 4)) fail(400, 'CLIENT_ADDRESS_INVALID');
  return expanded
    .slice(0, 4)
    .map((x) => x.padStart(4, '0'))
    .join(':');
}
async function limit(request, env, type, window, maximum) {
  const now = Date.now();
  const bucket = Math.floor(now / window);
  const key = await hmac(env.RATE_SECRET, `${type}:${address(request)}:${bucket}`);
  const row = await env.DB.prepare(
    'INSERT INTO counters(key,value,expires_at) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET value=value+1 RETURNING value'
  )
    .bind(key, (bucket + 1) * window + 2 * DAY)
    .first();
  if (row.value > maximum) fail(429, 'RATE_LIMIT');
}
async function lookup(env, key, hash) {
  const found = await env.DB.prepare('SELECT payload_hash FROM submission_keys WHERE key_hash=? AND expires_at>?')
    .bind(key, Date.now())
    .first();
  if (!found) return false;
  if (found.payload_hash !== hash) fail(409, 'SUBMISSION_CONFLICT');
  return true;
}
async function submit(request, env) {
  requireOrigin(request, env.PUBLIC_ORIGIN);
  const data = await body(request, ['postId', 'authorName', 'body', 'turnstileToken', 'submissionKey', 'website']);
  post(data.postId);
  const name = normalized(data.authorName, 2, 60, true);
  const text = normalized(data.body, 2, 3000);
  if (!UUID.test(data.submissionKey || '') || data.website) fail(400, 'VALIDATION_ERROR');
  const key = await digest(data.submissionKey);
  const hash = await digest(JSON.stringify([data.postId, name, text]));
  const accepted = () => json({ status: 'pending', messageCode: 'AWAITING_MODERATION' }, 202);
  if (await lookup(env, key, hash)) return accepted();
  if (!(await open(env, data.postId))) fail(409, 'COMMENTS_CLOSED');
  await limit(request, env, 'submission-short', 600000, 5);
  await limit(request, env, 'submission-day', DAY, 20);
  if (!(await verifyChallenge(env, data.turnstileToken, 'comment', data.submissionKey))) {
    if (await lookup(env, key, hash)) return accepted();
    fail(403, 'BOT_CHECK_FAILED');
  }
  const now = Date.now();
  const id = crypto.randomUUID();
  try {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM submission_keys WHERE key_hash=? AND expires_at<=?').bind(key, now),
      env.DB.prepare(
        'INSERT INTO comments(id,post_id,author_name,body,created_at,updated_at) VALUES(?,?,?,?,?,?)'
      ).bind(id, data.postId, name, text, now, now),
      env.DB.prepare('INSERT INTO submission_keys(key_hash,payload_hash,comment_id,expires_at) VALUES(?,?,?,?)').bind(
        key,
        hash,
        id,
        now + DAY
      ),
    ]);
  } catch (error) {
    if (await lookup(env, key, hash)) return accepted();
    if (/COMMENTS_CLOSED/.test(String(error))) fail(409, 'COMMENTS_CLOSED');
    if (/QUEUE_FULL|DAILY_LIMIT/.test(String(error))) fail(429, 'RATE_LIMIT');
    throw error;
  }
  return accepted();
}
async function verifyChallenge(env, token, action, key) {
  if (typeof token !== 'string' || !token || token.length > 2048) fail(403, 'BOT_CHECK_FAILED');
  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ secret: env.TURNSTILE_SECRET, response: token, idempotency_key: key }),
    });
    if (!response.ok) fail(503, 'BOT_CHECK_UNAVAILABLE');
    const result = await response.json();
    return (
      result.success === true && result.hostname === new URL(env.PUBLIC_ORIGIN).hostname && result.action === action
    );
  } catch {
    fail(503, 'BOT_CHECK_UNAVAILABLE');
  }
}

const pollId = 'new-year-sleep-2026';
const choices = ['sleep', 'midnight', 'party'];
const pollCookie = '__Host-ny26';

async function poll(request, env) {
  post(pollId);
  const voting = request.method === 'POST';
  if (!voting && request.method !== 'GET') fail(405, 'METHOD_NOT_ALLOWED');
  if (voting) {
    requireOrigin(request, env.PUBLIC_ORIGIN);
    await limit(request, env, 'poll-minute', 60000, 10);
  }
  if (!env.TURNSTILE_SECRET) fail(503, 'NOT_CONFIGURED');

  const key = new TextEncoder().encode(await hmac(env.RATE_SECRET, 'cookie:' + pollId));
  const raw = request.headers
    .get('Cookie')
    ?.split(/;\s*/)
    .find((c) => c.startsWith(pollCookie + '='));
  let voter;
  if (raw) {
    try {
      const { payload } = await jwtVerify(raw.slice(pollCookie.length + 1), key, {
        algorithms: ['HS256'],
        audience: pollId,
        requiredClaims: ['sub', 'exp'],
      });
      if (UUID.test(payload.sub)) voter = payload.sub;
    } catch {
      // Only a new page read can replace an invalid or expired identity.
    }
  }
  const headers = {};
  if (!voter) {
    if (voting) fail(403, 'POLL_COOKIE_REQUIRED');
    voter = crypto.randomUUID();
    const cookie = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setAudience(pollId)
      .setSubject(voter)
      .setExpirationTime('365d')
      .sign(key);
    headers['Set-Cookie'] = pollCookie + '=' + cookie + '; Max-Age=31536000; Path=/; Secure; HttpOnly; SameSite=Strict';
  }
  const hash = await digest(pollId + ':' + voter);
  if (voting) {
    const data = await body(request, ['choice', 'turnstileToken']);
    if (!choices.includes(data.choice)) fail(400, 'VALIDATION_ERROR');
    if (!(await verifyChallenge(env, data.turnstileToken, 'new_year_poll', crypto.randomUUID())))
      fail(403, 'BOT_CHECK_FAILED');
    await env.DB.prepare(
      'INSERT INTO poll_votes(poll_id,voter,choice) VALUES(?,?,?) ON CONFLICT(poll_id,voter) DO NOTHING'
    )
      .bind(pollId, hash, data.choice)
      .run();
  }
  const { results } = await env.DB.prepare(
    'SELECT choice,COUNT(*) AS n,MAX(voter=?) AS mine FROM poll_votes WHERE poll_id=? GROUP BY choice'
  )
    .bind(hash, pollId)
    .all();
  const counts = choices.map((choice) => results.find((r) => r.choice === choice)?.n ?? 0);
  return json({ counts, choice: results.find((r) => r.mine)?.choice ?? null }, 200, headers);
}

async function readComments(url, env) {
  const id = url.searchParams.get('postId');
  post(id);
  const after = cursor(url.searchParams.get('cursor'), id);
  const query = env.DB.prepare(
    "SELECT id,author_name,body,created_at FROM comments WHERE post_id=? AND status='approved' AND (created_at>? OR (created_at=? AND id>?)) ORDER BY created_at,id LIMIT 21"
  ).bind(id, after?.t ?? -1, after?.t ?? -1, after?.id ?? '');
  const [rows, gate] = canWrite(env, id) ? await env.DB.batch([query, closed(env, id)]) : [await query.all()];
  const page = rows.results.slice(0, 20);
  return json({
    items: page.map((r) => ({ id: r.id, authorName: r.author_name, body: r.body, createdAt: r.created_at })),
    nextCursor: rows.results.length > 20 ? makeCursor(page.at(-1), id) : null,
    submissionEnabled: Boolean(gate && gate.results.length === 0),
    translationEnabled: env.COMMENTS_TRANSLATION_ENABLED === 'true',
  });
}
async function identity(request, env) {
  if (
    !env.ACCESS_TEAM_DOMAIN ||
    !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(env.ACCESS_TEAM_DOMAIN) ||
    !env.ACCESS_AUD ||
    !env.ADMIN_EMAIL
  )
    fail(503, 'ACCESS_NOT_CONFIGURED');
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) fail(401, 'UNAUTHORIZED');
  const issuer = `https://${env.ACCESS_TEAM_DOMAIN}`;
  if (!jwks.has(issuer)) jwks.set(issuer, createRemoteJWKSet(new URL(issuer + '/cdn-cgi/access/certs')));
  let payload;
  try {
    ({ payload } = await jwtVerify(token, jwks.get(issuer), {
      issuer,
      audience: env.ACCESS_AUD,
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'iat', 'email'],
      clockTolerance: 5,
    }));
  } catch {
    fail(403, 'ACCESS_DENIED');
  }
  if (typeof payload.email !== 'string' || payload.email.toLowerCase() !== env.ADMIN_EMAIL.toLowerCase())
    fail(403, 'ACCESS_DENIED');
  return { email: payload.email.toLowerCase(), csrf: await hmac(env.RATE_SECRET, 'csrf:' + token) };
}
const transitions = {
  approve: ['pending', 'approved'],
  reject: ['pending', 'rejected'],
  hide: ['approved', 'hidden'],
  restore: ['hidden', 'approved'],
  requeue: ['rejected', 'pending'],
};
async function admin(request, url, env) {
  const user = await identity(request, env);
  if (request.method !== 'GET') {
    requireOrigin(request, env.ADMIN_ORIGIN);
    if (request.headers.get('X-CSRF-Token') !== user.csrf) fail(403, 'CSRF_DENIED');
  }
  if (url.pathname === '/api/session' && request.method === 'GET')
    return json({ csrfToken: user.csrf, posts: manifest.posts, email: user.email });
  if (url.pathname === '/api/comments' && request.method === 'GET') {
    const status = url.searchParams.get('status') || 'pending';
    if (!['pending', 'approved', 'rejected', 'hidden'].includes(status)) fail(400, 'VALIDATION_ERROR');
    const after = cursor(url.searchParams.get('cursor'), status);
    const rows = await env.DB.prepare(
      'SELECT * FROM comments WHERE status=? AND (created_at>? OR (created_at=? AND id>?)) ORDER BY created_at,id LIMIT 51'
    )
      .bind(status, after?.t ?? -1, after?.t ?? -1, after?.id ?? '')
      .all();
    const items = rows.results.slice(0, 50);
    return json({ items, nextCursor: rows.results.length > 50 ? makeCursor(items.at(-1), status) : null });
  }
  if (url.pathname === '/api/settings' && request.method === 'GET')
    return json({
      writeGate: env.COMMENTS_WRITES_ENABLED === 'true',
      settings: (await env.DB.prepare('SELECT key,value FROM settings').all()).results,
    });
  if (url.pathname === '/api/settings' && request.method === 'PUT') {
    const data = await body(request, ['postId', 'closed']);
    if (typeof data.closed !== 'boolean') fail(400, 'VALIDATION_ERROR');
    if (data.postId !== undefined) post(data.postId);
    await env.DB.prepare(
      'INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'
    )
      .bind(data.postId ? 'closed:' + data.postId : 'writes', data.closed ? 'closed' : 'open')
      .run();
    return json({ ok: true });
  }
  const match = url.pathname.match(/^\/api\/comments\/([0-9a-f-]+)\/moderate$/i);
  if (match && request.method === 'POST') {
    if (!UUID.test(match[1])) fail(400, 'VALIDATION_ERROR');
    const data = await body(request, ['action', 'expectedVersion']);
    const pair = Object.hasOwn(transitions, data.action) ? transitions[data.action] : undefined;
    if (!pair || !Number.isSafeInteger(data.expectedVersion)) fail(400, 'VALIDATION_ERROR');
    const row = await env.DB.prepare('SELECT * FROM comments WHERE id=?').bind(match[1]).first();
    if (!row) fail(404, 'COMMENT_NOT_FOUND');
    if (row.status === pair[1]) return json({ ok: true, status: row.status, version: row.version });
    if (row.status !== pair[0] || row.version !== data.expectedVersion) fail(409, 'VERSION_CONFLICT');
    const now = Date.now();
    const results = await env.DB.batch([
      env.DB.prepare(
        'INSERT INTO moderation_events(id,comment_id,action,old_status,new_status,actor,created_at) SELECT ?,id,?,status,?,?,? FROM comments WHERE id=? AND version=? AND status=?'
      ).bind(crypto.randomUUID(), data.action, pair[1], user.email, now, row.id, row.version, pair[0]),
      env.DB.prepare(
        'UPDATE comments SET status=?,version=version+1,updated_at=? WHERE id=? AND version=? AND status=?'
      ).bind(pair[1], now, row.id, row.version, pair[0]),
    ]);
    if (!results[1].meta.changes) fail(409, 'VERSION_CONFLICT');
    return json({ ok: true, status: pair[1], version: row.version + 1 });
  }
  if (url.pathname.startsWith('/api/')) fail(405, 'METHOD_NOT_ALLOWED');
  if (request.method !== 'GET') fail(405, 'METHOD_NOT_ALLOWED');
  const resources = {
    '/': [adminHtml, 'text/html; charset=utf-8'],
    '/admin.js': [adminScript, 'text/javascript; charset=utf-8'],
    '/admin.css': [adminStyle, 'text/css; charset=utf-8'],
  };
  const resource = resources[url.pathname];
  if (!resource) fail(404, 'NOT_FOUND');
  return new Response(resource[0], {
    headers: {
      'Content-Type': resource[1],
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    },
  });
}
const detect = (text) => {
  const ru = (text.match(/[а-яё]/gi) || []).length;
  const en = (text.match(/[a-z]/gi) || []).length;
  return ru ? 'ru' : en ? 'en' : null;
};
async function translateOne(id, topic, target, env) {
  const unavailable = { commentId: id, targetLocale: target, status: 'unavailable' };
  const row = await env.DB.prepare("SELECT body FROM comments WHERE id=? AND post_id=? AND status='approved'")
    .bind(id, topic)
    .first();
  if (!row) return unavailable;
  const source = detect(row.body);
  if (!source || source === target) return { ...unavailable, status: 'original', text: row.body };
  const hash = await digest(row.body);
  const bind = [id, hash, target, PROVIDER];
  const cached = await env.DB.prepare(
    "SELECT t.translated_text FROM comment_translations t JOIN comments c ON c.id=t.comment_id WHERE t.comment_id=? AND t.content_hash=? AND t.target_locale=? AND t.provider_version=? AND c.status='approved' AND c.post_id=?"
  )
    .bind(...bind, topic)
    .first();
  if (cached) return { ...unavailable, status: 'translated', text: cached.translated_text };
  if (env.COMMENTS_TRANSLATION_ENABLED !== 'true' || !env.AI) return unavailable;
  const now = Date.now();
  const owner = crypto.randomUUID();
  const key = await digest(JSON.stringify(bind));
  const lease = await env.DB.prepare(
    'INSERT INTO translation_leases(key,owner,expires_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET owner=excluded.owner,expires_at=excluded.expires_at WHERE expires_at<? RETURNING owner'
  )
    .bind(key, owner, now + 30000, now)
    .first();
  if (!lease) return { ...unavailable, status: 'pending' };
  try {
    const day = Math.floor(now / DAY);
    const budget = await env.DB.prepare(
      'INSERT INTO translation_budget(day,calls,characters) SELECT ?,1,? WHERE ?<=100000 ON CONFLICT(day) DO UPDATE SET calls=calls+1,characters=characters+excluded.characters WHERE calls<100 AND characters+excluded.characters<=100000 RETURNING calls'
    )
      .bind(day, size(row.body), size(row.body))
      .first();
    if (!budget) return unavailable;
    const disabled = await env.DB.prepare("SELECT 1 FROM settings WHERE key='translation-blocked' AND value=?")
      .bind(String(day))
      .first();
    if (disabled) return unavailable;
    let timer;
    const result = await Promise.race([
      env.AI.run(MODEL, {
        text: row.body,
        source_lang: source === 'ru' ? 'russian' : 'english',
        target_lang: target === 'ru' ? 'russian' : 'english',
      }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('TRANSLATION_TIMEOUT')), 8000);
      }),
    ]).finally(() => clearTimeout(timer));
    const text = result?.translated_text;
    if (typeof text !== 'string' || !text.trim() || size(text) > 12000) return unavailable;
    const inserted = await env.DB.prepare(
      "INSERT OR IGNORE INTO comment_translations(comment_id,content_hash,target_locale,provider_version,translated_text,created_at) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM comments WHERE id=? AND status='approved' AND body=?) AND EXISTS(SELECT 1 FROM translation_leases WHERE key=? AND owner=? AND expires_at>?)"
    )
      .bind(...bind, text, Date.now(), id, row.body, key, owner, Date.now())
      .run();
    const approved = await env.DB.prepare("SELECT 1 FROM comments WHERE id=? AND status='approved'").bind(id).first();
    return inserted.meta.changes && approved ? { ...unavailable, status: 'translated', text } : unavailable;
  } catch (error) {
    if (/429|quota|limit/i.test(String(error)))
      await env.DB.prepare(
        "INSERT INTO settings(key,value) VALUES('translation-blocked',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
      )
        .bind(String(Math.floor(Date.now() / DAY)))
        .run();
    return unavailable;
  } finally {
    await env.DB.prepare('DELETE FROM translation_leases WHERE key=? AND owner=?').bind(key, owner).run();
  }
}
async function translate(request, env) {
  requireOrigin(request, env.PUBLIC_ORIGIN);
  const data = await body(request, ['postId', 'commentIds', 'targetLocale']);
  post(data.postId);
  if (
    !['ru', 'en'].includes(data.targetLocale) ||
    !Array.isArray(data.commentIds) ||
    data.commentIds.length < 1 ||
    data.commentIds.length > 20 ||
    data.commentIds.some((id) => typeof id !== 'string' || !UUID.test(id))
  )
    fail(400, 'VALIDATION_ERROR');
  await limit(request, env, 'translation', 60000, 30);
  const ids = [...new Set(data.commentIds)];
  const items = [];
  const started = Date.now();
  // Two in flight; stop admitting work after 20s. Unprocessed entries can be retried.
  const queue = [...ids];
  await Promise.all(
    [0, 1].map(async () => {
      while (queue.length) {
        const id = queue.shift();
        items.push(
          Date.now() - started < 20000
            ? await translateOne(id, data.postId, data.targetLocale, env)
            : { commentId: id, targetLocale: data.targetLocale, status: 'pending' }
        );
      }
    })
  );
  return json({ items: ids.map((id) => items.find((x) => x.commentId === id)) });
}
export async function cleanup(env) {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM submission_keys WHERE expires_at<=?').bind(now),
    env.DB.prepare('DELETE FROM counters WHERE key IN (SELECT key FROM counters WHERE expires_at<=? LIMIT 1000)').bind(
      now
    ),
    env.DB.prepare('DELETE FROM translation_leases WHERE expires_at<=?').bind(now),
    env.DB.prepare('DELETE FROM translation_budget WHERE day<?').bind(Math.floor(now / DAY) - 7),
    env.DB.prepare(
      "DELETE FROM comments WHERE id IN (SELECT id FROM comments WHERE status IN ('pending','rejected') AND updated_at<? LIMIT 500)"
    ).bind(now - 30 * DAY),
  ]);
}
export default {
  async fetch(request, env) {
    const requestId = crypto.randomUUID();
    try {
      const url = new URL(request.url);
      if (url.origin === env.ADMIN_ORIGIN) return await admin(request, url, env);
      if (url.origin !== env.PUBLIC_ORIGIN) fail(403, 'HOST_DENIED');
      if (env.EDGE_LIMIT_REQUIRED === 'true') {
        const limiter = request.method === 'GET' ? env.READ_LIMIT : env.WRITE_LIMIT;
        if (!limiter) fail(503, 'SERVICE_UNAVAILABLE');
        const key = await hmac(env.RATE_SECRET, 'edge:' + address(request));
        if (!(await limiter.limit({ key })).success) fail(429, 'RATE_LIMIT');
      }
      if (url.pathname === PREFIX + '/polls/' + pollId) return await poll(request, env);
      if (url.pathname === PREFIX + '/comments') {
        if (request.method === 'GET') return await readComments(url, env);
        if (request.method === 'POST') return await submit(request, env);
        fail(405, 'METHOD_NOT_ALLOWED');
      }
      if (url.pathname === PREFIX + '/translations' && request.method === 'POST') return await translate(request, env);
      fail(404, 'NOT_FOUND');
    } catch (error) {
      const known = error instanceof Failure;
      const status = known ? error.status : 503;
      const code = known ? error.code : 'SERVICE_UNAVAILABLE';
      // Never log request bodies, visitor names, tokens, IPs or raw dependency errors.
      if (!known) console.error(JSON.stringify({ requestId, code }));
      return json({ error: { code, message: code, requestId } }, status, status === 429 ? { 'Retry-After': '60' } : {});
    }
  },
  async scheduled(_controller, env) {
    await cleanup(env);
  },
};
