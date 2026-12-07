import fs from 'node:fs';
import path from 'node:path';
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

/** A name the glob loader does not match: a hidden file or folder. */
const isHidden = (name: string) => name.startsWith('.');

/**
 * True when the glob loader may find a `.md` file in `dir` (at its top
 * level, or anywhere below it): one whose path has no hidden (`.name`) file
 * or folder in it, as the glob skips those.
 */
function hasMarkdown(dir: string, recursive: boolean): boolean {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { recursive, withFileTypes: true });
  } catch {
    return false;
  }
  return entries.some((entry) => {
    const file = path.join(entry.parentPath, entry.name);
    if (path.relative(dir, file).split(path.sep).some(isHidden)) return false;
    if (entry.isSymbolicLink()) {
      // The glob follows links, which this listing does not: a linked
      // folder may hold one (it is left to the glob to look).
      try {
        return fs.statSync(file).isDirectory() ? recursive : entry.name.endsWith('.md');
      } catch {
        return false;
      }
    }
    return entry.isFile() && entry.name.endsWith('.md');
  });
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
  // In `astro dev`, the listener that waits for an empty folder's first file.
  let waiting: ((added: string) => void) | undefined;
  return {
    name: 'markdown-folder',
    load: async (context) => {
      const { watcher, logger } = context;
      if (waiting) watcher?.off('add', waiting);
      waiting = undefined;
      const dir = fileURLToPath(new URL(base.replace(/\/?$/, '/'), context.config.root));
      if (hasMarkdown(dir, recursive)) {
        await inner.load(context);
        return;
      }
      emptyCollection(context.store);
      if (!watcher) return;
      // The glob loader watches a folder only once it has files: load it
      // when the first one is added, so `astro dev` needs no restart.
      const onAdd = () => {
        if (waiting !== onAdd || !hasMarkdown(dir, recursive)) return;
        watcher.off('add', onAdd);
        waiting = undefined;
        inner.load(context).catch((error: unknown) => {
          logger.error(`Could not load ${base}: ${error instanceof Error ? error.message : error}`);
        });
      };
      waiting = onAdd;
      watcher.add(dir);
      watcher.on('add', onAdd);
    }
  };
}
