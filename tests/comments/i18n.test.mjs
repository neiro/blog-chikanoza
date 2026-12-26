import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile, readdir } from 'node:fs/promises';

const output = await build({ entryPoints: ['src/utils/post-locales.ts'], bundle: true, format: 'esm', write: false });
const { validatePostTranslations, selectPostsByLocale, selectPublishedPosts } = await import(
  'data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].text).toString('base64')
);
const post = (lang, translationKey = 'same-topic', overrides = {}) => ({
  lang,
  translationKey,
  publishDate: new Date('2026-08-18T00:00:00Z'),
  permalink: '/' + lang,
  ...overrides,
});

test('L01/L05 catalog selects one version per identity with explicit-language fallback', () => {
  const ru = post('ru');
  const en = post('en');
  const onlyRu = post('ru', 'only-ru');
  const posts = validatePostTranslations([ru, en, onlyRu]);
  assert.deepEqual(selectPostsByLocale(posts, 'en'), [en, onlyRu]);
  assert.deepEqual(selectPostsByLocale(posts, 'ru'), [ru, onlyRu]);
  assert.deepEqual(selectPostsByLocale(posts), [ru, onlyRu]);
});
test('L03 duplicate language, conflicting publication and cover fail before build', () => {
  assert.throws(() => validatePostTranslations([post('ru'), post('ru')]), /Duplicate/);
  assert.throws(
    () => validatePostTranslations([post('ru'), post('en', 'same-topic', { publishDate: new Date('2026-08-19') })]),
    /dates differ/
  );
  assert.throws(
    () =>
      validatePostTranslations([
        post('ru', 'same-topic', { image: 'one.png' }),
        post('en', 'same-topic', { image: 'two.png' }),
      ]),
    /images differ/
  );
});
test('L03 adding a translation or moving its URL preserves topic identity and common cover', () => {
  const ru = post('ru', 'unchanged-id', { image: 'cover.png' });
  const en = post('en', 'unchanged-id', { permalink: '/moved-url' });
  validatePostTranslations([en, ru]);
  assert.equal(en.translationKey, ru.translationKey);
  assert.equal(en.image, 'cover.png');
  assert.equal(selectPostsByLocale([ru, en], 'en')[0].permalink, '/moved-url');
});
test('L02/L06 built routes retain archive and real reciprocal alternates only', async () => {
  const identities = JSON.parse(await readFile('src/data/post-identities.json', 'utf8'));
  assert.equal(Object.keys(identities).length, 18);
  const manifest = JSON.parse(await readFile('workers/comments/posts.generated.json', 'utf8'));
  for (const item of manifest.posts) {
    for (const [lang, variant] of Object.entries(item.variants)) {
      const html = await readFile('dist' + variant.canonicalPath + '/index.html', 'utf8');
      assert.match(html, new RegExp('<html[^>]*lang="' + lang + '"'));
      if (process.env.PUBLIC_COMMENTS_ENABLED === 'true') {
        assert.ok(html.includes('data-post-id="' + item.postId + '"'), variant.canonicalPath);
        assert.equal((html.match(/data-comment-form(?=[\s>])/g) || []).length, 1, variant.canonicalPath);
      } else {
        assert.ok(!html.includes('data-comment-form'), variant.canonicalPath);
      }
      const alternates = [...html.matchAll(/<link rel="alternate" hreflang="(ru|en)" href="([^"]+)"/g)];
      assert.equal(alternates.length, Object.keys(item.variants).length);
      for (const [, otherLang, href] of alternates)
        assert.equal(href, 'https://chikanoza.com' + item.variants[otherLang].canonicalPath);
    }
  }
});

test('L03 drafts, future dates and invalid dates never enter a public catalog or manifest', () => {
  const now = Date.parse('2026-10-17T00:00:00Z');
  const visible = post('ru', 'visible');
  const draft = post('en', 'draft', { draft: true });
  const future = post('en', 'future', { publishDate: new Date(now + 1) });
  const invalid = post('en', 'invalid', { publishDate: new Date('invalid') });
  const boundary = post('en', 'boundary', { publishDate: new Date(now) });
  assert.deepEqual(selectPublishedPosts([draft, visible, future, invalid, boundary], now), [boundary, visible]);
});

test('L05 all built catalog pages have one card per logical post and working fallback links', async () => {
  const manifest = JSON.parse(await readFile('workers/comments/posts.generated.json', 'utf8'));
  for (const locale of ['en', 'ru']) {
    const directory = 'dist' + (locale === 'ru' ? '/ru' : '') + '/blog';
    const pages = [directory + '/index.html'];
    for (const entry of await readdir(directory, { withFileTypes: true }))
      if (entry.isDirectory() && /^\d+$/.test(entry.name)) pages.push(directory + '/' + entry.name + '/index.html');
    const links = [];
    for (const page of pages) {
      const html = await readFile(page, 'utf8');
      for (const [article] of html.matchAll(/<article\b[^>]*>[\s\S]*?<\/article>/g)) {
        const href = article.match(/<h[23]\b[^>]*>[\s\S]*?<a\b[^>]*href="([^"]+)"/i)?.[1];
        assert.ok(href, 'Post title link in ' + page);
        links.push(href.replace(/\/$/, ''));
      }
    }
    const expected = manifest.posts.map((p) =>
      (p.variants[locale] || p.variants.ru || p.variants.en).canonicalPath.replace(/\/$/, '')
    );
    assert.equal(new Set(links).size, links.length);
    assert.deepEqual([...links].sort(), expected.sort());
  }
});
