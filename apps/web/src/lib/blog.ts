import { getCollection, type CollectionEntry } from 'astro:content';

/**
 * A blog post: a Markdown file in `src/content/blog`, or a post of the site's
 * data repository (see `src/content.config.ts`).
 */
export type Post = CollectionEntry<'blog'>;

/**
 * Every post, newest first. The web-template's comparison, so posts of the
 * same day are listed in the same order on both templates.
 */
export async function getAllPosts(): Promise<Post[]> {
  return (await getCollection('blog')).sort((a, b) => (a.data.date < b.data.date ? 1 : -1));
}

/**
 * The day a post is dated, formatted in UTC. A front-matter date without a
 * time (`2026-01-15`) is midnight UTC, so this is that day whatever the
 * build machine's time zone.
 */
export function formatDate(date: Date): string {
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC'
  });
}

/** The `YYYY-MM-DD` of a post date (for `<time datetime>`). */
export function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}
