import type { Post } from '~/types';
import type { Locale } from '~/i18n';

export function selectPublishedPosts(posts: Post[], now = Date.now()): Post[] {
  return posts
    .filter((post) => !post.draft && post.publishDate.valueOf() <= now)
    .sort((a, b) => b.publishDate.valueOf() - a.publishDate.valueOf());
}

export function validatePostTranslations(posts: Post[], primaryLocale: Locale = 'ru'): Post[] {
  const identities = new Set<string>();
  const primary = new Map<string, Post>();
  for (const post of posts) {
    const identity = `${post.translationKey}:${post.lang}`;
    if (identities.has(identity)) throw new Error(`Duplicate post language: ${identity}`);
    identities.add(identity);
    const other = primary.get(post.translationKey!);
    if (other && other.publishDate.valueOf() !== post.publishDate.valueOf())
      throw new Error(`Translated publication dates differ: ${post.translationKey}`);
    if (other?.image && post.image && other.image !== post.image)
      throw new Error(`Translated cover images differ: ${post.translationKey}`);
    if (!other || post.lang === primaryLocale) primary.set(post.translationKey!, post);
  }
  for (const post of posts) post.image ??= primary.get(post.translationKey!)!.image;
  return posts;
}

export function selectPostsByLocale(posts: Post[], locale?: Locale): Post[] {
  const groups = new Map<string, Post[]>();
  for (const post of posts) {
    const key = post.translationKey!;
    groups.set(key, [...(groups.get(key) ?? []), post]);
  }
  return [...groups.values()].map(
    (group) => group.find((post) => post.lang === locale) ?? group.find((post) => post.lang === 'ru') ?? group[0]
  );
}
