import type { APIRoute } from 'astro';
import { fetchPosts } from '~/utils/blog';
import { getLocalePermalink, type Locale } from '~/i18n';

export const GET: APIRoute = async () => {
  const posts = await fetchPosts();
  const groups = new Map<
    string,
    { postId: string; originalLocale: Locale; variants: Record<string, { title: string; canonicalPath: string }> }
  >();
  for (const post of posts) {
    const postId = post.translationKey!;
    const locale = post.lang ?? 'ru';
    const group = groups.get(postId) ?? { postId, originalLocale: locale, variants: {} };
    if (locale === 'ru') group.originalLocale = 'ru';
    group.variants[locale] = { title: post.title, canonicalPath: getLocalePermalink(locale, post.permalink, 'post') };
    groups.set(postId, group);
  }
  return new Response(JSON.stringify({ posts: [...groups.values()] }), {
    headers: { 'Content-Type': 'application/json' },
  });
};
