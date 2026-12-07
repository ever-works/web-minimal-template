import { getCollection, type CollectionEntry } from 'astro:content';

/** A blog post: a Markdown file in `src/content/blog` (see `src/content.config.ts`). */
export type Post = CollectionEntry<'blog'>;

/** Every post, newest first. */
export async function getAllPosts(): Promise<Post[]> {
  return (await getCollection('blog')).sort(
    (a, b) => b.data.date.getTime() - a.data.date.getTime()
  );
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
