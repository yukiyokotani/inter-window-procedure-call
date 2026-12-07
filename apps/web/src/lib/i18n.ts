import { localize, parsePath, type Lang, type Text } from '@/site';

/**
 * The page's language. The build writes one HTML document per route and
 * language (`vite/routes.ts`), and `<html lang>` is the only thing that
 * differs between them, so it is read once here.
 */
export const lang: Lang = document.documentElement.lang === 'ja' ? 'ja' : 'en';

/** Picks the wording for the page's language. */
export function tr<A, B>(en: A, ja: B): A | B {
  return lang === 'ja' ? ja : en;
}

/** The entry of a `{ en, ja }` text for the page's language. */
export const text = (value: Text) => value[lang];

/** A site path (`/docs/`) in the page's language. */
export const href = (path: string) => localize(path, lang);

/** This page in the other language, for the language switch. */
export function alternate(): { lang: Lang; label: string; href: string } {
  const other: Lang = lang === 'en' ? 'ja' : 'en';
  const { path } = parsePath(window.location.pathname);
  return {
    lang: other,
    label: other === 'ja' ? '日本語' : 'English',
    href: localize(path, other)
  };
}
