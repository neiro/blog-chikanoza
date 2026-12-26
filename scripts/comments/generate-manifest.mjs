import { readFile, writeFile } from 'node:fs/promises';
const manifest = JSON.parse(await readFile(new URL('../../dist/comments-posts.json', import.meta.url), 'utf8'));
if (!Array.isArray(manifest.posts) || !manifest.posts.length)
  throw new Error('No published posts in comments manifest');
const ids = new Set();
for (const post of manifest.posts) {
  if (!/^[a-zA-Z0-9_-]{1,160}$/.test(post.postId) || ids.has(post.postId))
    throw new Error('Invalid or duplicate comment post ID');
  ids.add(post.postId);
}
await writeFile(
  new URL('../../workers/comments/posts.generated.json', import.meta.url),
  JSON.stringify(manifest, null, 2) + '\n'
);
console.log(`Comments manifest: ${ids.size} logical posts`);
