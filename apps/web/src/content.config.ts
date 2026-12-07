import { defineCollection, z } from 'astro:content';
import { markdownFolder } from './lib/content-loaders';
import { withDataRepository } from './lib/data-collections';

/**
 * Blog posts: `src/content/blog/**` + `.md`, or a blog's posts from the site's
 * data repository when the build has one (`DATA_REPOSITORY`, see
 * `src/lib/data-repository.ts`).
 */
const blog = defineCollection({
  loader: withDataRepository(
    'posts',
    markdownFolder({ base: './src/content/blog', recursive: true })
  ),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    date: z.coerce.date(),
    author: z.string()
  })
});

/**
 * Site pages: `src/content/pages/<slug>.md`, published at `/pages/<slug>`,
 * or a website's pages / a knowledge base's articles from the site's data
 * repository. The id is the file name as it is (no slugging), and the front
 * matter is read leniently by `src/lib/pages.ts` (`title`, `description`,
 * `order`, `section`), as the web-template reads `content/pages`. The folder
 * is optional: the template ships no pages.
 */
const pages = defineCollection({
  loader: withDataRepository(
    'pages',
    markdownFolder({
      base: './src/content/pages',
      generateId: ({ entry }) => entry.replace(/\.md$/, '')
    })
  )
});

export const collections = { blog, pages };
