import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, unlinkSync } from 'node:fs';
import { resolve, relative, join, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const directory = process.argv[2];
if (!directory)
  throw new Error('Usage: node scripts/comments/backup.mjs <existing-private-directory> [--preview] [--retain-week]');
const target = resolve(directory);
const canonical = realpathSync(target);
const relation = relative(realpathSync(root), canonical);
if (!relation.startsWith('..' + sep) && relation !== '..' && !isAbsolute(relation))
  throw new Error('Backups must be outside the source repository');
if (target !== canonical || !lstatSync(target).isDirectory()) throw new Error('Use a private directory without links');
const preview = process.argv.includes('--preview');
const output = join(
  canonical,
  `comments-${preview ? 'preview-' : ''}${new Date().toISOString().replaceAll(':', '-')}.sql`
);
const partial = output + '.part';
mkdirSync(join(root, '.tmp/wrangler'), { recursive: true });
const args = [
  'd1',
  'export',
  'DB',
  '--remote',
  '--config',
  join(root, 'workers/comments/wrangler.jsonc'),
  '--output',
  partial,
];
if (preview) args.push('--env', 'preview');
else args.push('--env', '');
execFileSync(process.execPath, [join(root, 'node_modules/wrangler/bin/wrangler.js'), ...args], {
  stdio: 'inherit',
  env: { ...process.env, WRANGLER_LOG_PATH: join(root, '.tmp/wrangler/backup.log'), WRANGLER_SEND_METRICS: 'false' },
});
const exported = lstatSync(partial);
if (!exported.isFile() || !exported.size) throw new Error('Export did not produce SQL');
renameSync(partial, output);
console.log(`Backup saved: ${output}`);
if (process.argv.includes('--retain-week')) {
  const cutoff = Date.now() - 7 * 86400000;
  const pattern = /^comments-(preview-)?(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2}\.\d{3}Z)\.sql$/;
  for (const name of readdirSync(canonical)) {
    const match = pattern.exec(name);
    if (!match || Boolean(match[1]) !== preview) continue;
    const timestamp = Date.parse([match[2], match[3], match[4]].join(':'));
    const path = join(canonical, name);
    const stat = lstatSync(path);
    if (timestamp < cutoff && stat.isFile() && stat.mtimeMs < cutoff && stat.nlink === 1) unlinkSync(path);
  }
}
