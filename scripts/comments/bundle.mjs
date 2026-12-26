import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = new URL('../../', import.meta.url);
mkdirSync(new URL('.tmp/wrangler', root), { recursive: true });
execFileSync(
  process.execPath,
  [
    fileURLToPath(new URL('node_modules/wrangler/bin/wrangler.js', root)),
    'deploy',
    '--dry-run',
    '--env',
    'preview',
    '--config',
    fileURLToPath(new URL('workers/comments/wrangler.jsonc', root)),
    '--outdir',
    fileURLToPath(new URL('workers/comments/.bundle', root)),
  ],
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      WRANGLER_SEND_METRICS: 'false',
      WRANGLER_LOG_PATH: fileURLToPath(new URL('.tmp/wrangler/build.log', root)),
    },
  }
);
