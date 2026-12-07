import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { glob, type Loader, type LoaderContext } from 'astro/loaders';

/**
 * Leaves the collection empty but present in the store, so `getCollection()`
 * answers [] quietly. (A collection with no entry at all makes it log "does
 * not exist or is empty" on every call: once per page that lists it.)
 */
export function emptyCollection(store: LoaderContext['store']): void {
  store.clear();
  // Setting an entry creates the collection; deleting it leaves it empty.
  store.set({ id: 'placeholder', data: {} });
  store.delete('placeholder');
}

/** True when `dir` holds a `.md` file (at its top level, or anywhere below it). */
function hasMarkdown(dir: string, recursive: boolean): boolean {
  try {
    return fs
      .readdirSync(dir, { recursive, withFileTypes: true })
      .some((entry) => entry.isFile() && entry.name.endsWith('.md'));
  } catch {
    return false;
  }
}

export interface MarkdownFolderOptions {
  /** The folder, relative to the project root (as for the glob loader). */
  base: string;
  /** Read the folders below `base` too. */
  recursive?: boolean;
  /** As the glob loader's `generateId`; its default when left out. */
  generateId?: Parameters<typeof glob>[0]['generateId'];
}

/**
 * The glob loader for a folder of Markdown files, except that a missing or
 * empty folder gives an empty collection without a warning (and clears
 * entries left in the content cache by an earlier build), as the template's
 * optional folders often have no files.
 */
export function markdownFolder({
  base,
  recursive = false,
  generateId
}: MarkdownFolderOptions): Loader {
  const pattern = recursive ? '**/*.md' : '*.md';
  const inner = glob(generateId ? { pattern, base, generateId } : { pattern, base });
  return {
    name: 'markdown-folder',
    load: async (context) => {
      const dir = fileURLToPath(new URL(base.replace(/\/?$/, '/'), context.config.root));
      if (!hasMarkdown(dir, recursive)) {
        emptyCollection(context.store);
        return;
      }
      await inner.load(context);
    }
  };
}
