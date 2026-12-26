import { getAsset } from './utils/permalinks';
import { getLocaleBlogPermalink, getLocaleHomePermalink, getLocalePermalink, type Locale, t } from './i18n';

export const getHeaderData = (locale: Locale) => ({
  links: [
    { text: t('nav.home', locale), href: getLocaleHomePermalink(locale) },
    { text: t('nav.blog', locale), href: getLocaleBlogPermalink(locale) },
    { text: t('nav.about', locale), href: getLocalePermalink(locale, '/about') },
    { text: t('nav.contact', locale), href: getLocalePermalink(locale, '/contact') },
  ],
});

export const getFooterData = (locale: Locale) => ({
  links: [
    { text: t('nav.contact', locale), href: getLocalePermalink(locale, '/contact') },
    { text: 'Instagram', href: 'https://instagram.com/chikanoza' },
    { text: 'YouTube', href: 'https://youtube.com/@VyacheslavRedkin' },
    { text: 'RSS', href: getAsset('/rss.xml') },
  ],
});
