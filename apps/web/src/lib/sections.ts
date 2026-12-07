import { siteConfig } from '../config/site';

/**
 * Home sections are optional: each one renders only when its list in
 * `src/config/site.ts` has entries, so a site without logos, testimonials,
 * plans or FAQs shows no empty heading for them. Links to a hidden section
 * (or to `/pricing` when it has nothing to show) are dropped from the
 * header, the footer and the hero, so no link leads to a missing anchor.
 */

/** True when `/pricing` has something to show: plans or FAQs. */
export function hasPricingPage(): boolean {
  return Boolean(siteConfig.pricing?.plans?.length || siteConfig.faq?.items?.length);
}

/** Links that point at an optional section, and whether that section is shown. */
const SECTION_LINKS: Record<string, () => boolean> = {
  '/pricing': hasPricingPage,
  '/#features': () => Boolean(siteConfig.features?.items?.length),
  '/#how-it-works': () => Boolean(siteConfig.steps?.items?.length),
  '/#pricing': () => Boolean(siteConfig.pricing?.plans?.length),
  '/#faq': () => Boolean(siteConfig.faq?.items?.length)
};

/** False only for a link to an optional section that is not shown. */
export function isLiveHref(href: string): boolean {
  // `#faq` is the home page's `/#faq`, and `/pricing/` is `/pricing`.
  let key = href.startsWith('#') ? `/${href}` : href;
  if (key.length > 1) key = key.replace(/\/+$/, '');
  return Object.hasOwn(SECTION_LINKS, key) ? SECTION_LINKS[key]() : true;
}

/** `links` without the ones that point at a hidden section. */
export function liveLinks<T extends { href: string }>(links: readonly T[]): T[] {
  return links.filter((link) => isLiveHref(link.href));
}
