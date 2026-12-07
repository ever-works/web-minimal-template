import { isUnifiedProcessor, unified, type MarkdownRenderer } from '@astrojs/markdown-remark';
import type { Loader, LoaderContext } from 'astro/loaders';
import { emptyCollection } from './content-loaders';
import { getDataEntries } from './data-repository';

/** A hast node, as far as `rehypeRawHtmlAsText` looks at it. */
interface HastNode {
  type: string;
  children?: HastNode[];
}

/**
 * rehype plugin: HTML written in the Markdown is shown as text instead of
 * being put into the page, as the web-template's react-markdown does. The
 * data repository is content, not the site's code.
 */
function rehypeRawHtmlAsText() {
  const visit = (node: HastNode): void => {
    for (const child of node.children ?? []) {
      if (child.type === 'raw') child.type = 'text';
      else visit(child);
    }
  };
  return (tree: HastNode) => visit(tree);
}

const renderers = new WeakMap<LoaderContext['config'], Promise<MarkdownRenderer>>();

/**
 * The site's Markdown pipeline (its processor's plugins, syntax highlighting,
 * smart quotes, heading ids), with HTML shown as text. Entries are rendered
 * without a file path, so their images are left as written (no image
 * pipeline for files the build does not own), as on the web-template.
 */
function dataMarkdownRenderer(config: LoaderContext['config']): Promise<MarkdownRenderer> {
  let renderer = renderers.get(config);
  if (!renderer) {
    const { markdown, image } = config;
    const configured = isUnifiedProcessor(markdown.processor)
      ? markdown.processor.options
      : undefined;
    renderer = unified({
      ...configured,
      rehypePlugins: [...(configured?.rehypePlugins ?? []), rehypeRawHtmlAsText]
    }).createRenderer({
      image,
      syntaxHighlight: markdown.syntaxHighlight,
      shikiConfig: markdown.shikiConfig,
      gfm: markdown.gfm,
      smartypants: markdown.smartypants
    });
    renderers.set(config, renderer);
  }
  return renderer;
}

type StoreEntry = Parameters<LoaderContext['store']['set']>[0];

/**
 * `fallback` (the committed folder), unless the build has a data repository
 * whose `site.yml` gives this collection its entries
 * (`src/lib/data-repository.ts` `getDataEntries`): a blog's posts; a
 * website's or a knowledge base's pages (and no posts); no posts for a
 * landing page. A blog or a landing page keeps the committed pages.
 */
export function withDataRepository(collection: 'posts' | 'pages', fallback: Loader): Loader {
  return {
    name: `data-repository-${collection}`,
    load: async (context) => {
      const items = getDataEntries()?.[collection];
      if (!items) {
        await fallback.load(context);
        return;
      }
      const { store, parseData, generateDigest, logger } = context;
      let entries: StoreEntry[];
      try {
        const renderer = await dataMarkdownRenderer(context.config);
        entries = await Promise.all(
          items.map(async ({ slug, content, ...fields }) => {
            const data = await parseData({ id: slug, data: { ...fields } });
            const { code, metadata } = await renderer.render(content, { frontmatter: {} });
            return {
              id: slug,
              data,
              body: content,
              rendered: {
                html: code,
                metadata: {
                  ...metadata,
                  imagePaths: metadata.localImagePaths.concat(metadata.remoteImagePaths)
                }
              },
              digest: generateDigest({ data: fields, content })
            };
          })
        );
      } catch (error) {
        logger.warn(
          `The data repository's ${collection} could not be read (${error instanceof Error ? error.message : error}); using the committed ones.`
        );
        await fallback.load(context);
        return;
      }
      if (entries.length === 0) {
        emptyCollection(store);
        return;
      }
      store.clear();
      for (const entry of entries) store.set(entry);
    }
  };
}
