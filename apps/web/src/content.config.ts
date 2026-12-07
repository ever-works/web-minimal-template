import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';
import { markdownFolder } from './lib/content-loaders';

const blog = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/blog' }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    date: z.coerce.date(),
    author: z.string()
  })
});

/**
 * Site pages: `src/content/pages/<slug>.md`, published at `/pages/<slug>`.
 * The id is the file name as it is (no slugging), and the front matter is
 * read leniently by `src/lib/pages.ts` (`title`, `description`, `order`,
 * `section`), as the web-template reads `content/pages`. The folder is
 * optional: the template ships no pages.
 */
const pages = defineCollection({
  loader: markdownFolder({
    base: './src/content/pages',
    generateId: ({ entry }) => entry.replace(/\.md$/, '')
  })
});

export const collections = { blog, pages };
