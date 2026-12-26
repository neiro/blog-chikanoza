import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../', import.meta.url));
const source = process.argv[2];
if (!source || !existsSync(resolve(source)) || !process.argv.includes('--isolated-preview'))
  throw new Error(
    'Restore requires an SQL file and --isolated-preview. Production restore is intentionally not automated.'
  );
mkdirSync(join(root, '.tmp/wrangler'), { recursive: true });
execFileSync(
  process.execPath,
  [
    join(root, 'node_modules/wrangler/bin/wrangler.js'),
    'd1',
    'execute',
    'DB',
    '--remote',
    '--env',
    'preview',
    '--config',
    join(root, 'workers/comments/wrangler.jsonc'),
    '--file',
    resolve(source),
  ],
  {
    stdio: 'inherit',
    env: { ...process.env, WRANGLER_LOG_PATH: join(root, '.tmp/wrangler/restore.log'), WRANGLER_SEND_METRICS: 'false' },
  }
);
console.log(
  'Restore imported into preview only. Reapply the private deletion ledger and verify row counts before use.'
);
