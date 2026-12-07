import { getCollection, type CollectionEntry } from 'astro:content';
import type { NavItem } from '../config/site';
import { siteConfig } from './site';

/**
 * Site pages: Markdown files in `src/content/pages/<slug>.md`, published at
 * `/pages/<slug>`. Front matter: `title`, `description`, an optional
 * numeric `order` (lower first; pages without one follow, by title) and an
 * optional `section`. Pages that share a `section` are listed together on
 * the `/pages` index and in the footer; a site whose pages have no section
 * shows them without an index, in a "Pages" footer column.
 *
 * The same rules as the web-template's `lib/pages.ts`.
 */

/** A slug that is safe as a file name and a URL segment. */
const SAFE_SLUG = /^[a-z0-9][a-z0-9_-]*$/i;

/** The `/pages` index route. */
export const PAGES_INDEX_HREF = '/pages';

export interface PageMeta {
  slug: string;
  title: string;
  description: string;
  order?: number;
  /** The section the page is listed under, when it has one. */
  section?: string;
}

export interface Page extends PageMeta {
  /** The collection entry, for `render()`. */
  entry: CollectionEntry<'pages'>;
}

function toPage(entry: CollectionEntry<'pages'>): Page {
  const data = (entry.data ?? {}) as Record<string, unknown>;
  const slug = entry.id;
  const order = Number(data.order);
  const page: Page = {
    slug,
    title: typeof data.title === 'string' && data.title.trim() ? data.title.trim() : slug,
    description: typeof data.description === 'string' ? data.description.trim() : '',
    order: data.order !== undefined && Number.isFinite(order) ? order : undefined,
    entry
  };
  // A section written as a number (`section: 2024`) is kept as text.
  const section =
    typeof data.section === 'string' || typeof data.section === 'number'
      ? String(data.section).replace(/\s+/g, ' ').trim()
      : '';
  if (section) page.section = section;
  return page;
}

function byOrderThenTitle(a: PageMeta, b: PageMeta): number {
  const ao = a.order ?? Number.POSITIVE_INFINITY;
  const bo = b.order ?? Number.POSITIVE_INFINITY;
  if (ao !== bo) return ao < bo ? -1 : 1;
  return a.title.localeCompare(b.title);
}

/** Every page, in nav order. Empty when `src/content/pages` has none. */
export async function getAllPages(): Promise<Page[]> {
  return (await getCollection('pages'))
    .filter((entry) => SAFE_SLUG.test(entry.id))
    .map(toPage)
    .sort(byOrderThenTitle);
}

export async function getPage(slug: string): Promise<Page | null> {
  if (!SAFE_SLUG.test(slug)) return null;
  return (await getAllPages()).find((page) => page.slug === slug) ?? null;
}

/** The meta of a page, without its entry. */
function meta({ entry: _entry, ...page }: Page): PageMeta {
  return page;
}

function pageLink(page: PageMeta): NavItem {
  return { label: page.title, href: `/pages/${page.slug}` };
}

/** `/pages/<slug>` links for every page. */
export async function getPageLinks(): Promise<NavItem[]> {
  return (await getAllPages()).map(pageLink);
}

/**
 * Links to the pages that have no section, for the header and the footer's
 * "Pages" column. On a site whose pages have no section that is every page;
 * pages with a section are reached through the `/pages` index and the
 * footer's section columns instead.
 */
export async function getUnsectionedPageLinks(): Promise<NavItem[]> {
  return (await getAllPages()).filter((page) => !page.section).map(pageLink);
}

/** Pages that share a `section`, in nav order. */
export interface PageSection {
  title: string;
  /** Id of the section's heading on the `/pages` index. */
  anchor: string;
  pages: PageMeta[];
}

/** A URL-safe id for a section heading, unique among `taken`. */
function sectionAnchor(title: string, index: number, taken: Set<string>): string {
  const base =
    title
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || `section-${index + 1}`;
  let anchor = base;
  for (let n = 2; taken.has(anchor); n++) anchor = `${base}-${n}`;
  taken.add(anchor);
  return anchor;
}

/**
 * Element ids derived from a section's anchor (`<anchor>--title`). Anchors
 * never contain `--` (each run of other characters becomes one hyphen),
 * so a derived id can never equal another section's anchor.
 */
export function sectionTitleId(section: Pick<PageSection, 'anchor'>): string {
  return `${section.anchor}--title`;
}

/**
 * The pages that have a section, grouped by it (case-insensitively; the
 * first page's spelling names the group). Sections come in the order of
 * their first page, pages keep their nav order. Empty when no page has a
 * section.
 */
export async function getPageSections(): Promise<PageSection[]> {
  const groups = new Map<string, PageSection>();
  const taken = new Set<string>();
  for (const page of await getAllPages()) {
    if (!page.section) continue;
    const key = page.section.toLowerCase();
    let group = groups.get(key);
    if (!group) {
      group = {
        title: page.section,
        anchor: sectionAnchor(page.section, groups.size, taken),
        pages: []
      };
      groups.set(key, group);
    }
    group.pages.push(meta(page));
  }
  return [...groups.values()];
}

/**
 * The label the site's own links give the `/pages` index (for example
 * "Articles"), else "Pages".
 */
export function pagesIndexLabel(): string {
  const links = [...siteConfig.nav, ...siteConfig.footer.columns.flatMap((col) => col.links)];
  return links.find((link) => link.href === PAGES_INDEX_HREF)?.label.trim() || 'Pages';
}

/**
 * The page links the header adds to the site's own nav: the pages without a
 * section and, when pages have sections, the `/pages` index (it is not added
 * twice when the nav links it already). On a site whose pages have no
 * section, every page.
 */
export async function getHeaderPageLinks(): Promise<NavItem[]> {
  const links = await getUnsectionedPageLinks();
  if ((await getPageSections()).length === 0) return links;
  return [{ label: pagesIndexLabel(), href: PAGES_INDEX_HREF }, ...links];
}

/**
 * Up to `count` other pages of `page`'s section: the ones after it, then
 * from the start of the section, so every page is linked from another.
 */
export function morePagesInSection(section: PageSection, slug: string, count: number): PageMeta[] {
  const at = section.pages.findIndex((page) => page.slug === slug);
  const after = [...section.pages.slice(at + 1), ...section.pages.slice(0, Math.max(at, 0))];
  return after.filter((page) => page.slug !== slug).slice(0, count);
}

/** The `/pages` index link for a section's heading. */
export function sectionHref(section: Pick<PageSection, 'anchor'>): string {
  return `${PAGES_INDEX_HREF}#${section.anchor}`;
}
