import type { PaginateFunction } from 'astro';
import { getCollection, render } from 'astro:content';
import type { CollectionEntry } from 'astro:content';
import type { Post, Taxonomy } from '~/types';
import legacyIdentities from '~/data/post-identities.json';
import { validatePostTranslations, selectPostsByLocale, selectPublishedPosts } from './post-locales';
import { APP_BLOG } from 'astrowind:config';
import { cleanSlug, trimSlash, BLOG_BASE, POST_PERMALINK_PATTERN, CATEGORY_BASE, TAG_BASE } from './permalinks';
import {
  contentDefaultLocale,
  getLocaleBlogPermalink,
  getLocalePermalink,
  locales,
  localizePath,
  type Locale,
} from '~/i18n';

const generatePermalink = async ({
  id,
  slug,
  publishDate,
  category,
}: {
  id: string;
  slug: string;
  publishDate: Date;
  category: string | undefined;
}) => {
  const year = String(publishDate.getFullYear()).padStart(4, '0');
  const month = String(publishDate.getMonth() + 1).padStart(2, '0');
  const day = String(publishDate.getDate()).padStart(2, '0');
  const hour = String(publishDate.getHours()).padStart(2, '0');
  const minute = String(publishDate.getMinutes()).padStart(2, '0');
  const second = String(publishDate.getSeconds()).padStart(2, '0');

  const permalink = POST_PERMALINK_PATTERN.replace('%slug%', slug)
    .replace('%id%', id)
    .replace('%category%', category || '')
    .replace('%year%', year)
    .replace('%month%', month)
    .replace('%day%', day)
    .replace('%hour%', hour)
    .replace('%minute%', minute)
    .replace('%second%', second);

  return permalink
    .split('/')
    .map((el) => trimSlash(el))
    .filter((el) => !!el)
    .join('/');
};

const getNormalizedPost = async (post: CollectionEntry<'post'>): Promise<Post> => {
  const { id, data } = post;
  const { Content, remarkPluginFrontmatter } = await render(post);

  const {
    publishDate: rawPublishDate = new Date(),
    updateDate: rawUpdateDate,
    title,
    excerpt,
    image,
    tags: rawTags = [],
    category: rawCategory,
    author,
    draft = false,
    lang: rawLang,
    translationKey,
    metadata = {},
  } = data;

  const slug = cleanSlug(id); // cleanSlug(rawSlug.split('/').pop());
  const identity = translationKey || (legacyIdentities as Record<string, string>)[slug];
  if (!identity && !draft) throw new Error(`Set a stable translationKey for new post: ${slug}`);
  const publishDate = new Date(rawPublishDate);
  const updateDate = rawUpdateDate ? new Date(rawUpdateDate) : undefined;

  const category = rawCategory
    ? {
        slug: cleanSlug(rawCategory),
        title: rawCategory,
      }
    : undefined;

  const tags = rawTags.map((tag: string) => ({
    slug: cleanSlug(tag),
    title: tag,
  }));

  return {
    id: id,
    slug: slug,
    permalink: await generatePermalink({ id, slug, publishDate, category: category?.slug }),

    publishDate: publishDate,
    updateDate: updateDate,

    title: title,
    excerpt: excerpt,
    image: image,

    category: category,
    tags: tags,
    author: author,

    draft: draft,

    metadata,

    Content: Content,
    // or 'content' in case you consume from API

    readingTime: remarkPluginFrontmatter?.readingTime,
    lang: (rawLang ?? contentDefaultLocale) as Locale,
    translationKey: identity,
  };
};

const load = async function (): Promise<Array<Post>> {
  const posts = await getCollection('post');
  const normalizedPosts = posts.map(async (post) => await getNormalizedPost(post));

  return validatePostTranslations(selectPublishedPosts(await Promise.all(normalizedPosts)), contentDefaultLocale);
};

let _posts: Array<Post>;

/** */
export const isBlogEnabled = APP_BLOG.isEnabled;
export const isRelatedPostsEnabled = APP_BLOG.isRelatedPostsEnabled;
export const isBlogListRouteEnabled = APP_BLOG.list.isEnabled;
export const isBlogPostRouteEnabled = APP_BLOG.post.isEnabled;
export const isBlogCategoryRouteEnabled = APP_BLOG.category.isEnabled;
export const isBlogTagRouteEnabled = APP_BLOG.tag.isEnabled;

export const blogListRobots = APP_BLOG.list.robots;
export const blogPostRobots = APP_BLOG.post.robots;
export const blogCategoryRobots = APP_BLOG.category.robots;
export const blogTagRobots = APP_BLOG.tag.robots;

export const blogPostsPerPage = APP_BLOG?.postsPerPage;

/** */
export const fetchPosts = async (): Promise<Array<Post>> => {
  if (!_posts) {
    _posts = await load();
  }

  return _posts;
};

const filterPostsByLocale = (posts: Array<Post>, locale?: Locale): Array<Post> => {
  if (!locale) return posts;
  return posts.filter((post) => (post.lang ?? contentDefaultLocale) === locale);
};

/** */
export const findPostsBySlugs = async (slugs: Array<string>): Promise<Array<Post>> => {
  if (!Array.isArray(slugs)) return [];

  const posts = await fetchPosts();

  return slugs.reduce(function (r: Array<Post>, slug: string) {
    posts.some(function (post: Post) {
      return slug === post.slug && r.push(post);
    });
    return r;
  }, []);
};

/** */
export const findPostsByIds = async (ids: Array<string>): Promise<Array<Post>> => {
  if (!Array.isArray(ids)) return [];

  const posts = await fetchPosts();

  return ids.reduce(function (r: Array<Post>, id: string) {
    posts.some(function (post: Post) {
      return id === post.id && r.push(post);
    });
    return r;
  }, []);
};

/** */
export const findLatestPosts = async ({ count, locale }: { count?: number; locale?: Locale }): Promise<Array<Post>> => {
  const _count = count || 4;
  const posts = await fetchPosts();

  const localized = filterPostsByLocale(posts, locale);
  return localized ? localized.slice(0, _count) : [];
};

/** */
export const getStaticPathsBlogList = async ({ paginate, locale }: { paginate: PaginateFunction; locale?: Locale }) => {
  if (!isBlogEnabled || !isBlogListRouteEnabled) return [];
  const posts = selectPostsByLocale(await fetchPosts(), locale);

  if (!posts.length) {
    const basePath = localizePath(`/${BLOG_BASE || ''}`, locale ?? contentDefaultLocale);
    return [
      {
        params: { blog: BLOG_BASE || undefined },
        props: {
          page: {
            data: [],
            start: 0,
            end: 0,
            total: 0,
            currentPage: 1,
            size: blogPostsPerPage || 0,
            lastPage: 1,
            url: {
              current: basePath,
              prev: undefined,
              next: undefined,
              first: undefined,
              last: undefined,
            },
          },
        },
      },
    ];
  }

  return paginate(posts, {
    params: { blog: BLOG_BASE || undefined },
    pageSize: blogPostsPerPage,
  });
};

/** */
export const getStaticPathsBlogPost = async ({ locale }: { locale?: Locale } = {}) => {
  if (!isBlogEnabled || !isBlogPostRouteEnabled) return [];
  const allPosts = await fetchPosts();
  const posts = filterPostsByLocale(allPosts, locale);
  return posts.flatMap((post) => ({
    params: {
      blog: post.permalink,
    },
    props: {
      post,
      languageLinks: locales.map((targetLocale) => {
        const translation =
          targetLocale === post.lang
            ? post
            : post.translationKey
              ? allPosts.find(
                  (candidate) => candidate.translationKey === post.translationKey && candidate.lang === targetLocale
                )
              : undefined;

        return {
          text: targetLocale.toUpperCase(),
          href: translation
            ? getLocalePermalink(targetLocale, translation.permalink, 'post')
            : getLocaleBlogPermalink(targetLocale),
          ariaLabel: translation ? undefined : targetLocale === 'ru' ? 'Блог на русском' : 'Blog in English',
          isAlternate: Boolean(translation),
          isActive: targetLocale === post.lang,
        };
      }),
    },
  }));
};

/** */
export const getStaticPathsBlogCategory = async ({
  paginate,
  locale,
}: {
  paginate: PaginateFunction;
  locale?: Locale;
}) => {
  if (!isBlogEnabled || !isBlogCategoryRouteEnabled) return [];

  const posts = filterPostsByLocale(await fetchPosts(), locale);
  const categories: Record<string, Taxonomy> = {};
  posts.map((post) => {
    if (post.category?.slug) {
      categories[post.category?.slug] = post.category;
    }
  });

  return Array.from(Object.keys(categories)).flatMap((categorySlug) =>
    paginate(
      posts.filter((post) => post.category?.slug && categorySlug === post.category?.slug),
      {
        params: { category: categorySlug, blog: CATEGORY_BASE || undefined },
        pageSize: blogPostsPerPage,
        props: { category: categories[categorySlug] },
      }
    )
  );
};

/** */
export const getStaticPathsBlogTag = async ({ paginate, locale }: { paginate: PaginateFunction; locale?: Locale }) => {
  if (!isBlogEnabled || !isBlogTagRouteEnabled) return [];

  const posts = filterPostsByLocale(await fetchPosts(), locale);
  const tags: Record<string, Taxonomy> = {};
  posts.map((post) => {
    if (Array.isArray(post.tags)) {
      post.tags.map((tag) => {
        tags[tag?.slug] = tag;
      });
    }
  });

  return Array.from(Object.keys(tags)).flatMap((tagSlug) =>
    paginate(
      posts.filter((post) => Array.isArray(post.tags) && post.tags.find((elem) => elem.slug === tagSlug)),
      {
        params: { tag: tagSlug, blog: TAG_BASE || undefined },
        pageSize: blogPostsPerPage,
        props: { tag: tags[tagSlug] },
      }
    )
  );
};

/** */
export async function getRelatedPosts(originalPost: Post, maxResults: number = 4, locale?: Locale): Promise<Post[]> {
  const allPosts = filterPostsByLocale(await fetchPosts(), locale);
  const originalTagsSet = new Set(originalPost.tags ? originalPost.tags.map((tag) => tag.slug) : []);

  const postsWithScores = allPosts.reduce((acc: { post: Post; score: number }[], iteratedPost: Post) => {
    if (iteratedPost.slug === originalPost.slug) return acc;

    let score = 0;
    if (iteratedPost.category && originalPost.category && iteratedPost.category.slug === originalPost.category.slug) {
      score += 5;
    }

    if (iteratedPost.tags) {
      iteratedPost.tags.forEach((tag) => {
        if (originalTagsSet.has(tag.slug)) {
          score += 1;
        }
      });
    }

    acc.push({ post: iteratedPost, score });
    return acc;
  }, []);

  postsWithScores.sort((a, b) => b.score - a.score);

  const selectedPosts: Post[] = [];
  let i = 0;
  while (selectedPosts.length < maxResults && i < postsWithScores.length) {
    selectedPosts.push(postsWithScores[i].post);
    i++;
  }

  return selectedPosts;
}
