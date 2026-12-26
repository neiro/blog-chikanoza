// Local browser fixture only. Never deploy this server or its fixture credentials.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { resolve, extname, join, relative } from 'node:path';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';

const origin = 'http://127.0.0.1:4331';
const adminOrigin = 'http://127.0.0.1:4332';
const compiled = await build({
  entryPoints: ['workers/comments/src/index.js'],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  write: false,
  loader: { '.html': 'text', '.txt': 'text', '.css': 'text' },
});
const code = compiled.outputFiles[0].text;
const worker = (await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))).default;
const mf = new Miniflare(
  convertV4MiniflareOptions({ modules: true, script: code, compatibilityDate: '2026-10-16', d1Databases: ['DB'] })
);
const db = await mf.getD1Database('DB');
await db.exec(await readFile('workers/comments/migrations/0001_comments.sql', 'utf8'));
const { privateKey, publicKey } = await generateKeyPair('RS256');
const jwk = await exportJWK(publicKey);
jwk.kid = 'browser-fixture';
jwk.alg = 'RS256';
const jwt = await new SignJWT({ email: 'fixture@example.invalid' })
  .setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
  .setIssuer('https://fixture.cloudflareaccess.com')
  .setAudience('browser-fixture')
  .setIssuedAt()
  .setExpirationTime('2h')
  .sign(privateKey);
globalThis.fetch = async (url) => {
  if (String(url).includes('/cdn-cgi/access/certs')) return Response.json({ keys: [jwk] });
  if (String(url).includes('/turnstile/v0/siteverify'))
    return Response.json({ success: true, hostname: '127.0.0.1', action: 'comment' });
  throw new Error('Unexpected external request in browser fixture');
};
const env = {
  DB: db,
  PUBLIC_ORIGIN: origin,
  ADMIN_ORIGIN: adminOrigin,
  RATE_SECRET: 'browser-fixture-only-not-a-production-secret-12345',
  TURNSTILE_SECRET: 'fixture-only',
  COMMENTS_WRITES_ENABLED: 'true',
  COMMENTS_TRANSLATION_ENABLED: 'true',
  ACCESS_TEAM_DOMAIN: 'fixture.cloudflareaccess.com',
  ACCESS_AUD: 'browser-fixture',
  ADMIN_EMAIL: 'fixture@example.invalid',
  AI: { run: async () => ({ translated_text: 'Hello from the shared comment thread. [fixture translation]' }) },
};
const topic = 'server-ms-sql-2026-08-18';
const now = Date.now();
await db
  .prepare(
    "INSERT INTO comments(id,post_id,author_name,body,status,created_at,updated_at) VALUES(?,?,?,?,'approved',?,?)"
  )
  .bind(
    crypto.randomUUID(),
    topic,
    'Тестовый читатель',
    'Привет из общей ленты комментариев. <script>Не выполняется</script>',
    now,
    now
  )
  .run();
const fixtureScript =
  "let callback;window.turnstile={render(element,options){callback=options.callback;queueMicrotask(()=>callback('browser-fixture-token'));return 'fixture'},reset(){queueMicrotask(()=>callback('browser-fixture-token'))}};";
const dist = resolve('dist');
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml',
};
function server(admin) {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url, admin ? adminOrigin : origin);
      if (url.pathname === '/__fixture/turnstile.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript' });
        res.end(fixtureScript);
        return;
      }
      if (admin || url.pathname.startsWith('/api/comments/v1/')) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const headers = new Headers(req.headers);
        headers.set('CF-Connecting-IP', '192.0.2.10');
        if (admin) headers.set('Cf-Access-Jwt-Assertion', jwt);
        const response = await worker.fetch(
          new Request(url, {
            method: req.method,
            headers,
            ...(['GET', 'HEAD'].includes(req.method) ? {} : { body: Buffer.concat(chunks) }),
          }),
          env
        );
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      let file = resolve(dist, '.' + decodeURIComponent(url.pathname));
      if (relative(dist, file).startsWith('..')) {
        res.writeHead(403);
        res.end();
        return;
      }
      if ((await stat(file).catch(() => null))?.isDirectory()) file = join(file, 'index.html');
      else if (!(await stat(file).catch(() => null))) file = join(file, 'index.html');
      let content = await readFile(file);
      if (extname(file) === '.html')
        content = Buffer.from(
          content.toString().replace('</head>', '<script src="/__fixture/turnstile.js"></script></head>')
        );
      res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream' });
      res.end(content);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  });
}
const publicServer = server(false);
const administration = server(true);
publicServer.listen(4331, '127.0.0.1');
administration.listen(4332, '127.0.0.1');
console.log('Browser fixture: http://127.0.0.1:4331/ru/18-08-2026 ; admin: http://127.0.0.1:4332');
process.on('SIGINT', async () => {
  publicServer.close();
  administration.close();
  await mf.dispose();
  process.exit();
});
