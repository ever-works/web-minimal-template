import { getCollection, type CollectionEntry } from 'astro:content';
import { getDataEntries } from './data-repository';

/**
 * A blog post: a Markdown file in `src/content/blog`, or a post of the site's
 * data repository (see `src/content.config.ts`).
 */
export type Post = CollectionEntry<'blog'>;

/**
 * Every post, newest first. A data repository's posts come in web-template's
 * order: its comparison never answers "same day", which lists posts of the
 * same day in the reverse of the repository's folder order. That order comes
 * from the reader's own list (`getDataEntries`): the content store lists its
 * entries by id, so it cannot carry it.
 */
export async function getAllPosts(): Promise<Post[]> {
  const posts = await getCollection('blog');
  const fromRepository = getDataEntries()?.posts;
  if (fromRepository) {
    const rank = new Map(
      [...fromRepository]
        .sort((a, b) => (a.date < b.date ? 1 : -1))
        .map((post, index) => [post.slug, index])
    );
    if (posts.every((post) => rank.has(post.id))) {
      return posts.sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
    }
  }
  return posts.sort((a, b) => b.data.date.getTime() - a.data.date.getTime());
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
