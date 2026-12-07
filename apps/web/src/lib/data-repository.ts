import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';
import { parse as parseYaml } from 'yaml';
import type { SiteConfig } from '../config/site';

/**
 * Build-time reader for the site's data repository (`DATA_REPOSITORY`).
 *
 * `scripts/clone.cjs` (run before `astro build` and `astro dev`) checks the
 * repository out into `.content/`. It holds the Ever Works `SiteContent`
 * v1 copy in `site.yml` (the `SiteConfig` keys except `url`, plus `version`,
 * `kind` and `author`) and one entry per folder in
 * `data/<slug>/<slug>.yml` + `<slug>.md`: a blog's posts, a website's pages,
 * a knowledge base's articles (grouped by their category).
 *
 * Everything here falls back to the committed files (`src/config/site.ts`,
 * `src/content/blog`, `src/content/pages`) when `DATA_REPOSITORY` is unset,
 * when the checkout is missing, or when what it holds cannot be read, and
 * says why in the build log. Build-time only (it reads the file system):
 * `src/lib/site.ts` lays the copy over the committed one, and the `blog` and
 * `pages` collections (`src/content.config.ts`) read the entries.
 *
 * The same rules as the web-template's `lib/data-repository.ts`, so a
 * content Work renders the same on both templates. One more check: a link
 * in the copy may not be `javascript:`, `vbscript:` or `data:`
 * (`isScriptLink`), as web-template's React blocks `javascript:` links and
 * Astro does not.
 */

/**
 * Where `scripts/clone.cjs` checks the data repository out (the app folder:
 * `pnpm build` and `pnpm dev` run there). Read at build time only.
 */
export const DATA_REPOSITORY_DIR = path.join(process.cwd(), '.content');

/**
 * Written by `scripts/clone.cjs` into the checkout's `.git` folder once a
 * fetch is complete: `{ source, commit }`, `source` being the SHA-256 of
 * the `DATA_REPOSITORY` value it fetched.
 */
const SOURCE_MARKER = path.join('.git', 'web-template-source.json');

/** The copy file of a content Work. */
const SITE_FILE = 'site.yml';
/** The `SiteContent` version this template reads. */
const SITE_VERSION = 1;
/** An entry folder name the template can use as a URL segment and file name. */
const SAFE_SLUG = /^[a-z0-9][a-z0-9_-]*$/;
/** A folder name the platform accepts in `data/` (its `SAFE_SLUG_PATTERN`). */
const STORED_SLUG = /^[a-zA-Z0-9_-]+$/;

/** The kinds of site a `site.yml` can describe, and where their entries go. */
export type SiteKind = 'blog' | 'landing-page' | 'website' | 'knowledge-base';
const SITE_KINDS: readonly SiteKind[] = ['blog', 'landing-page', 'website', 'knowledge-base'];

/** The copy `site.yml` sets: `SiteConfig` without `url` (`SITE_URL`). */
export type SiteCopy = Partial<Omit<SiteConfig, 'url'>>;

export interface DataPost {
  slug: string;
  title: string;
  description: string;
  /** `YYYY-MM-DD`. */
  date: string;
  author: string;
  content: string;
}

export interface DataPage {
  slug: string;
  title: string;
  description: string;
  order?: number;
  section?: string;
  content: string;
}

/**
 * The entries a data repository publishes. A folder that is `undefined`
 * keeps the committed files: a blog has no pages of its own, and a landing
 * page has neither (its posts folder is empty, as the platform renders it).
 */
export interface DataEntries {
  kind: SiteKind;
  posts?: DataPost[];
  pages?: DataPage[];
}

const LOG_PREFIX = '[data-repository]';

/**
 * The lines already printed. The content loaders and the pages load separate
 * copies of this module in one process, so the set lives on `globalThis`.
 */
const shared = globalThis as { __dataRepositoryLogged?: Set<string> };
const logged = (shared.__dataRepositoryLogged ??= new Set<string>());

/** One line per message and process (pages are read many times per build). */
function log(level: 'info' | 'warn', message: string): void {
  if (logged.has(message)) return;
  logged.add(message);
  (level === 'warn' ? console.warn : console.info)(`${LOG_PREFIX} ${message}`);
}

/** Thrown for content that is there but cannot be used; the message says what is wrong. */
class DataRepositoryError extends Error {}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * `DATA_REPOSITORY` as `astro build` / `astro dev` see it: the environment,
 * else the .env files, in Vite's order (`.env`, `.env.local`, `.env.<mode>`,
 * `.env.<mode>.local`, a later file winning). `scripts/clone.cjs` reads it
 * the same way, so both see the same value.
 */
function dataRepositoryValue(): string {
  const fromEnvironment = process.env.DATA_REPOSITORY;
  if (fromEnvironment !== undefined) return fromEnvironment.trim();
  const mode = import.meta.env.MODE;
  let value: string | undefined;
  for (const name of ['.env', '.env.local', `.env.${mode}`, `.env.${mode}.local`]) {
    try {
      const file = util.parseEnv(fs.readFileSync(path.join(process.cwd(), name), 'utf8'));
      if (file.DATA_REPOSITORY !== undefined) value = file.DATA_REPOSITORY;
    } catch {
      // No such file (or one that cannot be read): the next one.
    }
  }
  if (value === undefined) return '';
  // `astro build` copies the .env files into the environment after the
  // content is loaded and before the pages are rendered, expanding `$NAME`
  // in them. The environment wins over the files there, so setting it here
  // keeps the value read above (and by clone.cjs) for the whole build.
  process.env.DATA_REPOSITORY = value;
  return value.trim();
}

/**
 * The real checkout directory, or null when the build does not use one:
 * `DATA_REPOSITORY` unset (a checkout left from an earlier build is then
 * ignored), or no complete fetch of this `DATA_REPOSITORY` (the fetch
 * failed, did not run, or fetched another repository).
 */
function checkoutRoot(): string | null {
  const value = dataRepositoryValue();
  if (!value) return null;
  try {
    // `.native`: the spelling on disk, so a comparison by name cannot be
    // dodged by case (`.GIT`) or a short name (`GIT~1`) on Windows and macOS.
    const root = fs.realpathSync.native(DATA_REPOSITORY_DIR);
    const marker = path.join(root, SOURCE_MARKER);
    if (fs.lstatSync(marker).isFile()) {
      const { source } = JSON.parse(fs.readFileSync(marker, 'utf8'));
      if (source === crypto.createHash('sha256').update(value).digest('hex')) return root;
    }
  } catch {
    // No checkout, or no marker: reported below.
  }
  log(
    'warn',
    'DATA_REPOSITORY is set but .content/ holds no complete fetch of it (the fetch failed or did ' +
      'not run; see the scripts/clone.cjs output, and build with `pnpm build`): building with the ' +
      'committed content.'
  );
  return null;
}

/**
 * `relative` inside the checkout, or null when nothing is there. The data
 * repository is outside the site's control and a committed symbolic link
 * is checked out as one, so a path whose real location leaves the checkout
 * (a link to a file of the build machine) is refused rather than published.
 */
function repoPath(root: string, relative: string, kind: 'file' | 'directory'): string | null {
  const target = path.join(root, relative);
  let real: string;
  try {
    real = fs.realpathSync.native(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      // A link whose target is missing also answers ENOENT: nothing to read.
      return null;
    }
    throw error;
  }
  if (real !== root && !real.startsWith(root + path.sep)) {
    throw new DataRepositoryError(`${relative} links outside the data repository`);
  }
  // The checkout's own git folder is not content (it can hold a remote URL).
  const gitDir = path.join(root, '.git');
  if (real === gitDir || real.startsWith(gitDir + path.sep)) {
    throw new DataRepositoryError(`${relative} links into the repository's .git folder`);
  }
  const stat = fs.statSync(real);
  if (kind === 'file' ? !stat.isFile() : !stat.isDirectory()) {
    throw new DataRepositoryError(`${relative} is not a ${kind}`);
  }
  return real;
}

function readRepoFile(root: string, relative: string): string | null {
  const file = repoPath(root, relative, 'file');
  return file === null ? null : fs.readFileSync(file, 'utf8');
}

/**
 * YAML as the platform writes it (the `yaml` package). Duplicate keys,
 * which a hand edit can leave, keep the last value, as the platform reads
 * them.
 */
function parseYamlFile(source: string, relative: string): unknown {
  try {
    try {
      return parseYaml(source);
    } catch (error) {
      if (!errorMessage(error).includes('Map keys must be unique')) throw error;
      return parseYaml(source, { uniqueKeys: false });
    }
  } catch (error) {
    throw new DataRepositoryError(
      `${relative} is not valid YAML (${errorMessage(error).split('\n')[0]})`
    );
  }
}

// ---- site.yml --------------------------------------------------------------

/** What the build reads from `site.yml`, or why it reads nothing. */
type SiteFile =
  | { ok: true; site: Record<string, unknown>; kind: string }
  | { ok: false; reason: string; silent?: boolean };

let siteFile: SiteFile | undefined;

function readSiteFile(): SiteFile {
  if (siteFile) return siteFile;
  const root = checkoutRoot();
  if (!root) {
    siteFile = { ok: false, reason: 'no data repository', silent: true };
    return siteFile;
  }
  try {
    const source = readRepoFile(root, SITE_FILE);
    if (source === null) {
      siteFile = { ok: false, reason: `the data repository has no ${SITE_FILE}` };
    } else {
      const site = parseYamlFile(source, SITE_FILE);
      if (!isPlainObject(site)) {
        siteFile = { ok: false, reason: `${SITE_FILE} is not a mapping` };
      } else if (site.version !== SITE_VERSION) {
        siteFile = {
          ok: false,
          reason: `${SITE_FILE} has version ${JSON.stringify(site.version ?? null)}, this template reads version ${SITE_VERSION}`
        };
      } else {
        siteFile = { ok: true, site, kind: typeof site.kind === 'string' ? site.kind : '' };
      }
    }
  } catch (error) {
    siteFile = { ok: false, reason: errorMessage(error) };
  }
  return siteFile;
}

/**
 * Shape checks for the copy. Each answers the value with only the keys the
 * template knows (an extra key never reaches a component), leaves out an
 * optional key that is missing or null, and throws on a wrong type, naming
 * the field. Numbers are accepted as text (a hand-edited `price: 29`).
 */
type Shape<T> = (value: unknown, at: string) => T;

function fail(at: string, expected: string): never {
  throw new DataRepositoryError(`${at} must be ${expected}`);
}

const text: Shape<string> = (value, at) => {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return fail(at, 'text');
};

const flag: Shape<boolean> = (value, at) =>
  typeof value === 'boolean' ? value : fail(at, 'true or false');

function optional<T>(shape: Shape<T>): Shape<T | undefined> {
  return (value, at) => (value === undefined || value === null ? undefined : shape(value, at));
}

function list<T>(shape: Shape<T>): Shape<T[]> {
  return (value, at) =>
    Array.isArray(value) ? value.map((item, i) => shape(item, `${at}[${i}]`)) : fail(at, 'a list');
}

function record<T extends object>(fields: { [K in keyof T]-?: Shape<T[K]> }): Shape<T> {
  return (value, at) => {
    if (!isPlainObject(value)) return fail(at, 'a mapping');
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(fields) as (keyof T & string)[]) {
      const field = fields[key](value[key], `${at}.${key}`);
      if (field !== undefined) out[key] = field;
    }
    return out as T;
  };
}

const SAFE_PROTOCOL = /^(https?|ircs?|mailto|xmpp)$/i;

/**
 * True for a URL without a scheme (`/about`, `#faq`, `page?x=1:2`) or with
 * http(s), irc(s), mailto or xmpp: react-markdown's `defaultUrlTransform`
 * rule. `isMarkdownUrl` adds `tel:` and `sms:` to it for the data repository's
 * Markdown, as web-template does.
 */
export function isSafeUrl(url: string): boolean {
  const colon = url.indexOf(':');
  const questionMark = url.indexOf('?');
  const numberSign = url.indexOf('#');
  const slash = url.indexOf('/');
  return (
    colon === -1 ||
    (slash !== -1 && colon > slash) ||
    (questionMark !== -1 && colon > questionMark) ||
    (numberSign !== -1 && colon > numberSign) ||
    SAFE_PROTOCOL.test(url.slice(0, colon))
  );
}

/** A phone number to call or text. */
const PHONE_LINK = /^(tel|sms):/i;

/**
 * True for a URL the data repository's Markdown keeps, as web-template's
 * `markdownUrl` (its `apps/web/lib/links.ts`) does: relative, http(s), mailto,
 * irc(s), xmpp (`isSafeUrl`), `tel:` or `sms:`, and never a script link
 * (`isScriptLink`).
 */
export function isMarkdownUrl(url: string): boolean {
  if (isScriptLink(url)) return false;
  return isSafeUrl(url) || PHONE_LINK.test(url);
}

const SCRIPT_SCHEME = /^(javascript|vbscript|data)$/i;

/**
 * True for a `javascript:`, `vbscript:` or `data:` URL, read as a browser
 * reads it: spaces and control characters before it are dropped, and tabs
 * and line breaks inside it are removed (`java\tscript:` is `javascript:`).
 * web-template's copy is rendered by React 19, which blocks `javascript:`
 * links; every other scheme (`tel:`, `sms:`, ...) works there, and here too.
 * `vbscript:` and `data:` are refused as well: a link the site did not write
 * should not open a document the site did not write either.
 */
export function isScriptLink(url: string): boolean {
  const cleaned = url.replace(/^[\x00-\x20]+/, '').replace(/[\t\n\r]/g, '');
  const scheme = /^([a-z][a-z\d+.-]*):/i.exec(cleaned);
  return scheme !== null && SCRIPT_SCHEME.test(scheme[1]);
}

/** A link's address in the copy: anything but a `javascript:`, `vbscript:` or `data:` URL. */
const href: Shape<string> = (value, at) => {
  const url = text(value, at);
  return isScriptLink(url) ? fail(at, 'a link that is not javascript:, vbscript: or data:') : url;
};

const link = record<{ label: string; href: string }>({ label: text, href });

type Copy = Omit<SiteConfig, 'url'>;

/** Every `SiteConfig` key but `url`, in the template's order. */
const COPY_SHAPES: { [K in keyof Copy]-?: Shape<Copy[K]> } = {
  name: text,
  domain: text,
  tagline: text,
  description: text,
  nav: list(link),
  cta: link,
  hero: record<SiteConfig['hero']>({
    badge: optional(text),
    title: text,
    highlight: text,
    subtitle: text,
    primary: link,
    secondary: optional(link)
  }),
  logos: list(text),
  features: record<SiteConfig['features']>({
    eyebrow: text,
    title: text,
    subtitle: text,
    items: list(record({ icon: text, title: text, description: text }))
  }),
  steps: record<SiteConfig['steps']>({
    eyebrow: text,
    title: text,
    subtitle: text,
    items: list(record({ title: text, description: text }))
  }),
  pricing: record<SiteConfig['pricing']>({
    eyebrow: text,
    title: text,
    subtitle: text,
    plans: list(
      record<SiteConfig['pricing']['plans'][number]>({
        name: text,
        price: text,
        period: optional(text),
        description: text,
        features: list(text),
        cta: link,
        highlighted: optional(flag)
      })
    )
  }),
  testimonials: record<SiteConfig['testimonials']>({
    eyebrow: text,
    title: text,
    items: list(record({ quote: text, author: text, role: text }))
  }),
  faq: record<SiteConfig['faq']>({
    title: text,
    items: list(record({ question: text, answer: text }))
  }),
  finalCta: record<SiteConfig['finalCta']>({ title: text, subtitle: text, primary: link }),
  about: optional(
    record<NonNullable<SiteConfig['about']>>({
      eyebrow: optional(text),
      title: text,
      body: list(text),
      values: optional(list(record({ title: text, description: text })))
    })
  ),
  footer: record<SiteConfig['footer']>({
    columns: list(record({ title: text, links: list(link) })),
    social: list(link),
    legal: text
  })
};

/** `SiteConfig` keys a site may leave out; `site.yml` decides them (absent = none). */
export type OptionalCopyKey = 'about';
const OPTIONAL_COPY_KEYS: readonly OptionalCopyKey[] = ['about'];

function isOptionalCopyKey(key: keyof Copy): key is OptionalCopyKey {
  return (OPTIONAL_COPY_KEYS as readonly string[]).includes(key);
}

/** What `src/lib/site.ts` lays over the committed copy. */
export interface SiteCopyOverlay {
  copy: SiteCopy;
  /** Optional keys `site.yml` leaves out: the site shows none. */
  remove: OptionalCopyKey[];
}

/**
 * The copy to lay over the committed `siteConfig`, key by key: each
 * top-level key `site.yml` sets with the right shape replaces the committed
 * value whole (as the platform's renderer rewrites the file); a required key
 * it lacks, or sets with the wrong shape, keeps the committed value; an
 * optional key (`about`) follows `site.yml`, so a missing `about` shows the
 * template's own story. Null when there is no usable `site.yml`. Logs what
 * it skipped; called once per build by `src/lib/site.ts`.
 */
export function readSiteCopy(): SiteCopyOverlay | null {
  const file = readSiteFile();
  if (!file.ok) {
    if (!file.silent) log('warn', `Site copy: ${file.reason}; using src/config/site.ts.`);
    return null;
  }
  // The platform's rule: a site.yml without a name is not used as copy (its
  // entries still are).
  if (typeof file.site.name !== 'string') {
    log('warn', `Site copy: ${SITE_FILE} has no name; using src/config/site.ts.`);
    return null;
  }
  const copy: Record<string, unknown> = {};
  const remove: OptionalCopyKey[] = [];
  const missing: string[] = [];
  for (const key of Object.keys(COPY_SHAPES) as (keyof Copy)[]) {
    const value = file.site[key];
    if (value === undefined || value === null) {
      if (isOptionalCopyKey(key)) remove.push(key);
      else missing.push(key);
      continue;
    }
    try {
      copy[key] = COPY_SHAPES[key](value, `${SITE_FILE} ${key}`);
    } catch (error) {
      log('warn', `${errorMessage(error)}; keeping the committed "${key}".`);
    }
  }
  if (missing.length) {
    log('info', `${SITE_FILE} does not set ${missing.join(', ')}; keeping the committed values.`);
  }
  log(
    'info',
    `Site copy read from the data repository's ${SITE_FILE} (kind "${file.kind || 'none'}").`
  );
  return { copy: copy as SiteCopy, remove };
}

// ---- entries ---------------------------------------------------------------

/**
 * `YYYY-MM-DD` from a stored `updated_at` (`yyyy-MM-dd HH:mm`), else the
 * build day (as the platform dates a post it renders). A day that is not a
 * real date (`2024-13-01`) counts as none: it would fail the sitemap.
 */
function postDate(updatedAt: unknown): string {
  if (updatedAt instanceof Date && !Number.isNaN(updatedAt.getTime())) {
    return updatedAt.toISOString().slice(0, 10);
  }
  if (typeof updatedAt === 'string' && /^\d{4}-\d{2}-\d{2}/.test(updatedAt)) {
    const day = updatedAt.slice(0, 10);
    const parsed = new Date(`${day}T00:00:00Z`);
    if (!Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(day)) return day;
  }
  return new Date().toISOString().slice(0, 10);
}

interface Item {
  slug: string;
  data: Record<string, unknown>;
  markdown: string;
}

/** The platform's `slugifyText` (`packages/agent/src/utils/text.utils.ts`). */
function slugifyText(text: string): string {
  return text
    .normalize('NFKD')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\w-]+/g, '')
    .replace(/--+/g, '-');
}

/**
 * The platform's `entrySlug`: where its renderer publishes an entry whose
 * folder name is not a lower-case slug (a hand-made `My-Post`), derived
 * from its title, with a hash when the title has no Latin letters.
 */
function entrySlug(title: string): string {
  const slug = slugifyText(title)
    .replace(/^[-_]+|[-_]+$/g, '')
    .replace(/[-_]{2,}/g, '-');
  if (SAFE_SLUG.test(slug)) return slug;
  const hash = crypto.createHash('sha256').update(title.trim().normalize('NFC')).digest('hex');
  return `post-${hash.slice(0, 8)}`;
}

/**
 * Every entry under `data/`: a folder per entry, its fields in
 * `<folder>.yml` (or `.yaml`) and its body in `<folder>.md` (else the
 * item's `markdown` field). A folder without a YAML file or without a body
 * is not an entry, as on the platform. An entry is published under its
 * folder name when that is a lower-case slug, else under the platform's
 * `entrySlug` of its title; two entries with one slug: the later wins, as
 * when the platform writes both files. A folder name the platform would
 * not store is skipped with a warning. Throws on a file that cannot be read.
 */
function readItems(root: string): Item[] {
  const dataDir = repoPath(root, 'data', 'directory');
  if (!dataDir) return [];
  const items: Item[] = [];
  const names = fs
    .readdirSync(dataDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const folder of names) {
    if (!STORED_SLUG.test(folder)) {
      log(
        'warn',
        `data/${folder}: not a valid entry folder name (A-Z, a-z, 0-9, - and _), skipped.`
      );
      continue;
    }
    let relative = `data/${folder}/${folder}.yml`;
    let source = readRepoFile(root, relative);
    if (source === null) {
      relative = `data/${folder}/${folder}.yaml`;
      source = readRepoFile(root, relative);
    }
    if (source === null) continue;
    const parsed = parseYamlFile(source, relative);
    if (parsed === null || parsed === undefined) continue;
    if (!isPlainObject(parsed)) throw new DataRepositoryError(`${relative} is not a mapping`);
    const body = readRepoFile(root, `data/${folder}/${folder}.md`);
    const markdown = body ?? (typeof parsed.markdown === 'string' ? parsed.markdown : '');
    if (!markdown.trim()) continue;
    const slug = SAFE_SLUG.test(folder) ? folder : entrySlug(plainText(parsed.name));
    const at = items.findIndex((item) => item.slug === slug);
    if (at >= 0) items.splice(at, 1);
    items.push({ slug, data: parsed, markdown: markdown.trim() });
  }
  return items;
}

function plainText(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

/**
 * Category id -> display name, from `categories.yml` (or
 * `categories/categories.yml`). A missing or misshapen file gives an empty
 * map: articles then keep their category ids as section names.
 */
function readSectionNames(root: string): Map<string, string> {
  const names = new Map<string, string>();
  let list: unknown;
  try {
    const inFolder = repoPath(root, 'categories', 'directory') !== null;
    const relative = inFolder ? 'categories/categories.yml' : 'categories.yml';
    const source = readRepoFile(root, relative);
    list = source === null ? [] : parseYamlFile(source, relative);
  } catch (error) {
    log('warn', `Sections: ${errorMessage(error)}; using category ids as section names.`);
    return names;
  }
  if (!Array.isArray(list)) return names;
  for (const category of list) {
    if (!isPlainObject(category)) continue;
    const { id, name } = category;
    if (typeof id === 'string' && typeof name === 'string' && name.trim()) names.set(id, name);
  }
  return names;
}

/** The section of an article: its (first) category's display name, else the stored id. */
function sectionOf(category: unknown, names: ReadonlyMap<string, string>): string | undefined {
  const first = Array.isArray(category) ? category[0] : category;
  const id =
    typeof first === 'string'
      ? first
      : isPlainObject(first) && typeof first.id === 'string'
        ? first.id
        : '';
  const section = (names.get(id) ?? id).replace(/\s+/g, ' ').trim();
  return section || undefined;
}

function toPost(item: Item, author: string): DataPost {
  return {
    slug: item.slug,
    title: plainText(item.data.name) || item.slug,
    description: plainText(item.data.description),
    date: postDate(item.data.updated_at),
    author,
    content: item.markdown
  };
}

function toPage(item: Item, names: ReadonlyMap<string, string> | null): DataPage {
  const order = item.data.order;
  // The keys of a committed page (`src/lib/pages.ts` `toPage`), in its order.
  const page: DataPage = {
    slug: item.slug,
    title: plainText(item.data.name).trim() || item.slug,
    description: plainText(item.data.description).trim(),
    order: typeof order === 'number' && Number.isFinite(order) ? order : undefined,
    content: item.markdown
  };
  const section = names ? sectionOf(item.data.category, names) : undefined;
  if (section) page.section = section;
  return page;
}

let entries: DataEntries | null | undefined;

/**
 * The posts and pages the data repository publishes, by the `kind` in its
 * `site.yml`: a blog's entries are its posts; a website's are its pages; a
 * knowledge base's are pages listed under their section; a landing page
 * has no posts. Null (use the committed folders) without a data repository,
 * without a usable `site.yml` or an entry that cannot be read.
 */
export function getDataEntries(): DataEntries | null {
  if (entries !== undefined) return entries;
  entries = null;
  const file = readSiteFile();
  if (!file.ok) {
    if (!file.silent)
      log('warn', `Posts and pages: ${file.reason}; using src/content/blog and src/content/pages.`);
    return entries;
  }
  const kind = file.kind as SiteKind;
  if (!SITE_KINDS.includes(kind)) {
    log(
      'warn',
      `Posts and pages: ${SITE_FILE} kind ${JSON.stringify(file.kind)} is not one of ` +
        `${SITE_KINDS.join(', ')}; using src/content/blog and src/content/pages.`
    );
    return entries;
  }
  const root = checkoutRoot();
  if (!root) return entries;
  try {
    if (kind === 'landing-page') {
      entries = { kind, posts: [] };
    } else {
      const items = readItems(root);
      if (kind === 'blog') {
        // As the platform's renderer: no byline when site.yml has no name.
        const { name, author: byline } = file.site;
        const author =
          typeof name !== 'string' ? '' : typeof byline === 'string' ? byline : `The ${name} team`;
        entries = { kind, posts: items.map((item) => toPost(item, author)) };
      } else {
        const names = kind === 'knowledge-base' ? readSectionNames(root) : null;
        entries = { kind, posts: [], pages: items.map((item) => toPage(item, names)) };
      }
    }
  } catch (error) {
    log(
      'warn',
      `Posts and pages: ${errorMessage(error)}; using src/content/blog and src/content/pages.`
    );
    entries = null;
    return entries;
  }
  log(
    'info',
    `Entries read from the data repository (kind "${kind}"): ` +
      `${entries.posts?.length ?? 'committed'} post(s), ${entries.pages?.length ?? 'committed'} page(s).`
  );
  return entries;
}
