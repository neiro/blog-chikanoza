import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';

test('O02 local D1 SQL export restores into an isolated database', { timeout: 120000 }, () => {
  const root = resolve('.');
  mkdirSync('.tmp', { recursive: true });
  const directory = mkdtempSync(resolve('.tmp/comments-backup-'));
  const source = join(directory, 'source');
  const target = join(directory, 'restore');
  const output = join(directory, 'backup.sql');
  const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG_PATH: join(directory, 'wrangler.log') };
  function run(args, persist) {
    mkdirSync(persist, { recursive: true });
    const config = join(persist, 'wrangler.json');
    writeFileSync(
      config,
      JSON.stringify({
        name: 'comments-backup-fixture',
        compatibility_date: '2026-10-16',
        d1_databases: [
          { binding: 'DB', database_name: 'fixture', database_id: '00000000-0000-0000-0000-000000000001' },
        ],
      })
    );
    return execFileSync(
      process.execPath,
      [join(root, 'node_modules/wrangler/bin/wrangler.js'), 'd1', ...args, '--local', '--config', config],
      { env, cwd: persist, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    );
  }
  run(['execute', 'DB', '--file', join(root, 'workers/comments/migrations/0001_comments.sql')], source);
  run(
    [
      'execute',
      'DB',
      '--command',
      "INSERT INTO comments(id,post_id,author_name,body,status,created_at,updated_at) VALUES('backup-test-id','post-16-10-2026','Guest','Backup fixture','approved',1000,1000)",
    ],
    source
  );
  run(['export', 'DB', '--output', output], source);
  assert.ok(readFileSync(output, 'utf8').includes('Backup fixture'));
  run(['execute', 'DB', '--file', output], target);
  const result = JSON.parse(
    run(['execute', 'DB', '--command', 'SELECT id,status,body FROM comments', '--json'], target)
  );
  assert.deepEqual(result[0].results, [{ id: 'backup-test-id', status: 'approved', body: 'Backup fixture' }]);
  const deletion = "DELETE FROM comments WHERE id='backup-test-id'";
  run(['execute', 'DB', '--command', deletion], target);
  const deleted = JSON.parse(
    run(['execute', 'DB', '--command', 'SELECT COUNT(*) AS n FROM comments', '--json'], target)
  );
  assert.equal(deleted[0].results[0].n, 0);
});
