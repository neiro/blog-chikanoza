import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: ['src/scripts/comments.ts'],
  bundle: true,
  format: 'iife',
  write: false,
});
const markup = await readFile('src/components/blog/Comments.astro', 'utf8');

for (const failure of ['network error', 'stalled request']) {
  test(`Turnstile ${failure}: retry without losing the draft or sending it`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const fields = { authorName: { value: 'тест' }, body: { value: 'test off' } };
    const form = Object.assign(new EventTarget(), {
      elements: { namedItem: (name) => fields[name] },
      querySelector: () => ({}),
    });
    const retryTag = markup.match(/<button\b[^>]*data-reset-challenge[^>]*>/)?.[0];
    assert.ok(retryTag);
    const retry = { hidden: /\bhidden\b/.test(retryTag), focus() {} };
    const status = {};
    const nodes = {
      '[data-comment-form]': form,
      '[data-status]': status,
      '[data-reset-challenge]': retry,
      '[data-list]': { replaceChildren() {} },
    };
    const root = {
      dataset: { postId: 'christmas-2026', locale: 'ru', siteKey: 'local-only' },
      isConnected: true,
      querySelector: (selector) => nodes[selector] ?? {},
    };
    const scripts = [];
    const requests = [];
    const browser = {
      crypto,
      URLSearchParams,
      AbortSignal,
      setTimeout,
      clearTimeout,
      document: {
        querySelectorAll: () => [root],
        addEventListener() {},
        createElement: () => ({ remove() {} }),
        head: { append: (script) => scripts.push(script) },
      },
      FormData: class {
        get(name) {
          return fields[name]?.value;
        }
      },
      async fetch(url, { method }) {
        requests.push(method);
        assert.equal(url, '/api/comments/v1/comments?postId=christmas-2026');
        return { ok: true, json: async () => ({ items: [], submissionEnabled: true }) };
      },
    };
    browser.window = browser;
    runInNewContext(outputFiles[0].text, browser);
    await setImmediate();
    assert.equal(form.hidden, false);
    form.dispatchEvent(new Event('focusin'));
    form.dispatchEvent(new Event('input'));
    assert.equal(scripts.length, 1);
    assert.match(scripts[0].src, /turnstile\/v0\/api\.js/);
    await form.onsubmit(new Event('submit', { cancelable: true }));
    if (failure === 'network error') {
      scripts[0].onerror();
    } else {
      // The browser fires neither load nor error.
      t.mock.timers.tick(14_999);
      await setImmediate();
      assert.equal(retry.hidden, true);
      t.mock.timers.tick(1);
    }
    await setImmediate();
    assert.deepEqual(requests, ['GET']);
    assert.equal(fields.body.value, 'test off');
    assert.equal(fields.authorName.value, 'тест');
    assert.equal(retry.hidden, false, `Retry still hidden: ${status.textContent}`);
    retry.onclick();
    await setImmediate();
    assert.equal(scripts.length, 2, 'Retry must start a fresh request');
    let renders = 0;
    browser.turnstile = {
      render() {
        renders++;
        return 'active-widget';
      },
    };
    scripts[0].onload?.();
    scripts[0].onerror?.();
    await setImmediate();
    assert.equal(renders, 0, 'A stale response must not start a widget');
    scripts[1].onload();
    await setImmediate();
    assert.equal(renders, 1);
    t.mock.timers.tick(60_000);
    await setImmediate();
    assert.equal(retry.hidden, true, 'Loading timeout must not interrupt the active widget');
    assert.equal(fields.body.value, 'test off');
    assert.deepEqual(requests, ['GET']);
  });
}
