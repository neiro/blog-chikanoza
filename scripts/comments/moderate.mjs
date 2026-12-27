import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

const states = { pending: 'На проверке', approved: 'На сайте', rejected: 'Отклонённые', hidden: 'Скрытые' };
const actions = {
  approve: ['pending', 'approved', 'Опубликовать'],
  reject: ['pending', 'rejected', 'Отклонить'],
  hide: ['approved', 'hidden', 'Скрыть'],
  restore: ['hidden', 'approved', 'Вернуть на сайт'],
  requeue: ['rejected', 'pending', 'Вернуть на проверку'],
};

// Wrangler accepts SQL text, not parameters. Only fixed actions, UUIDs and integers enter SQL.
export function decision({ id, version, status }, action) {
  if (
    typeof id !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    typeof action !== 'string' ||
    !Object.hasOwn(actions, action) ||
    actions[action][0] !== status
  )
    throw new Error('Invalid decision');
  const [from, to] = actions[action];
  return `INSERT INTO moderation_events(id,comment_id,action,old_status,new_status,actor,created_at)
    SELECT '${crypto.randomUUID()}',id,'${action}',status,'${to}','owner-pc',${Date.now()} FROM comments
    WHERE id='${id}' AND version=${version} AND status='${from}' RETURNING id`;
}

export function queue(status, offset = 0) {
  if (!Object.hasOwn(states, status) || typeof status !== 'string' || !Number.isSafeInteger(offset) || offset < 0)
    throw new Error('Invalid queue');
  return `SELECT id,version,status,created_at,post_id,author_name,body FROM comments
    WHERE status='${status}' ORDER BY created_at DESC,id DESC LIMIT 6 OFFSET ${offset}`;
}

export function display(value) {
  return stripVTControlCharacters(String(value)).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ');
}

function query(sql) {
  const config = fileURLToPath(new URL('./wrangler.jsonc', import.meta.url));
  const cli = resolve('node_modules/wrangler/bin/wrangler.js');
  const raw = execFileSync(
    process.execPath,
    [cli, 'd1', 'execute', 'DB', '--remote', '--config', config, '--json', '--command', sql],
    {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 90000,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        WRANGLER_SEND_METRICS: 'false',
        WRANGLER_LOG_SANITIZE: 'true',
        WRANGLER_LOG_PATH: fileURLToPath(new URL('./moderate.log', import.meta.url)),
      },
    }
  );
  const [result] = JSON.parse(raw);
  if (!result?.success || !Array.isArray(result.results)) throw new Error('D1 unavailable');
  return result.results;
}

async function menu(input) {
  let status = 'pending',
    offset = 0;
  for (;;) {
    console.log('\nКомментарии chikanoza.com | ' + states[status] + ' | Загрузка...');
    const rows = query(queue(status, offset));
    if (!rows.length && offset) {
      offset = 0;
      continue;
    }
    if (!rows.length) console.log('Здесь пока нет комментариев.');
    rows.slice(0, 5).forEach((row, i) => {
      console.log(
        `\n[${i + 1}] ${display(row.post_id)} | ${new Date(row.created_at).toLocaleString('ru-RU')} | ${display(row.author_name)}`
      );
      console.log('  > ' + display(row.body));
    });
    console.log('\n1-5 Выбрать сообщение | 6 На проверке | 7 На сайте | 8 Отклонённые | 9 Скрытые');
    const choice = (await input.question('Enter Обновить | + Далее | - Назад | * Приём сообщений | 0 Выход: ')).trim();
    if (choice === '*') {
      const current = query("SELECT value FROM settings WHERE key='writes'")[0]?.value;
      const closed = current === 'closed';
      const label = closed ? 'Возобновить приём' : 'Остановить приём';
      const answer = await input.question(label + ' на всём сайте? 1 Да | Enter Отмена: ');
      if (answer === '1') {
        const value = closed ? 'open' : 'closed';
        query(
          `INSERT INTO settings(key,value) VALUES('writes','${value}') ON CONFLICT(key) DO UPDATE SET value=excluded.value`
        );
        console.log(closed ? 'Снята локальная блокировка приёма.' : 'Приём остановлен.');
      }
      continue;
    }
    if (choice === '0') return;
    if (choice === '+' && rows.length > 5) offset += 5;
    if (choice === '-') offset = Math.max(0, offset - 5);
    if (/^[6-9]$/.test(choice)) {
      status = Object.keys(states)[Number(choice) - 6];
      offset = 0;
    }
    if (!/^[1-5]$/.test(choice)) continue;
    const row = rows[Number(choice) - 1];
    if (!row) continue;
    const options = Object.keys(actions).filter((key) => actions[key][0] === status);
    console.log('\nВыбрано: ' + display(row.author_name) + ' | ' + display(row.body));
    const pick = await input.question(
      options.map((key, i) => i + 1 + ' ' + actions[key][2]).join(' | ') + ' | Enter Отмена: '
    );
    if (!/^[12]$/.test(pick)) continue;
    const action = options[Number(pick) - 1];
    if (!action) continue;
    const changed = query(decision(row, action));
    console.log(changed.length === 1 ? 'Готово: ' + states[actions[action][1]] : 'Статус изменился. Обновляю список.');
  }
}

if (import.meta.main) {
  const input = createInterface({ input: process.stdin, output: process.stdout });
  try {
    if (process.argv[2] === '--check')
      console.log(
        'Доступ к очереди: есть. На проверке: ' +
          query("SELECT count(*) AS n FROM comments WHERE status='pending'")[0].n
      );
    else await menu(input);
  } catch {
    console.error(
      'Нет подтверждения от Cloudflare. Проверьте соединение и вход Wrangler. Перед повтором обновите очередь.'
    );
    process.exitCode = 1;
  } finally {
    input.close();
  }
}
