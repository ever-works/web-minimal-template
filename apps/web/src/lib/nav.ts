import type { NavItem } from '../config/site';

/**
 * How many page links fit inline in the header: at most six links in all,
 * and at most 64 characters of labels (a page title counts as at most 24,
 * since longer ones are truncated). That keeps the row inside the header at
 * the `lg` breakpoint; the other pages are in the mobile menu and the footer.
 */
export const HEADER_LIMITS = { links: 6, chars: 64, pageChars: 24 } as const;

/** Links that conventionally close a menu: page links are placed before them. */
const CLOSING_LINKS = new Set(['/about', '/contact']);

/**
 * `nav` with `pages` added: before a closing run of About / Contact links,
 * else at the end. A page already linked from `nav` is not added twice.
 * With `limits`, only the pages that fit are added (`nav` itself is never cut).
 */
export function withPageLinks(
  nav: NavItem[],
  pages: NavItem[],
  limits?: { links: number; chars: number; pageChars: number }
): NavItem[] {
  const linked = new Set(nav.map((item) => item.href));
  let extra = pages.filter((page) => !linked.has(page.href));
  if (limits) {
    let links = nav.length;
    let chars = nav.reduce((sum, item) => sum + item.label.length, 0);
    const fits: NavItem[] = [];
    for (const page of extra) {
      const width = Math.min(page.label.length, limits.pageChars);
      if (links + 1 > limits.links || chars + width > limits.chars) break;
      fits.push(page);
      links += 1;
      chars += width;
    }
    extra = fits;
  }
  if (extra.length === 0) return nav;

  let at = nav.length;
  while (at > 0 && CLOSING_LINKS.has(nav[at - 1].href)) at--;
  return [...nav.slice(0, at), ...extra, ...nav.slice(at)];
}
