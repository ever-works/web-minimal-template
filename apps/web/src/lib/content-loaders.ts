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
 * True when the glob loader finds a `.md` file in `dir` (at its top level,
 * or anywhere below it): one whose path has no hidden (`.name`) file or
 * folder in it, as the glob skips those. Links are followed, as the glob
 * follows them; each folder is read once, so a cycle of links ends.
 */
function hasMarkdown(dir: string, recursive: boolean, seen = new Set<string>()): boolean {
  let entries: fs.Dirent[];
  try {
    const real = fs.realpathSync(dir);
    if (seen.has(real)) return false;
    seen.add(real);
    // One folder at a time: `readdirSync` with `recursive` follows linked
    // folders itself (Node 26 on Windows), so it never ends on a cycle.
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  return entries.some((entry) => {
    if (isHidden(entry.name)) return false;
    const file = path.join(dir, entry.name);
    let target: fs.Dirent | fs.Stats = entry;
    if (entry.isSymbolicLink()) {
      try {
        target = fs.statSync(file);
      } catch {
        return false; // A broken link.
      }
    }
    if (target.isFile()) return entry.name.endsWith('.md');
    return recursive && target.isDirectory() && hasMarkdown(file, true, seen);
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

type WatchEvent = 'add' | 'change' | 'unlink';
type Listener = (file: string) => void;
const WATCH_EVENTS: WatchEvent[] = ['add', 'change', 'unlink'];

interface Waiter {
  /** Removes the listeners; a load they started drops what it set up. */
  stop: () => void;
  /** The load the listeners started, while it runs. */
  running?: Promise<void>;
}

/**
 * In `astro dev`, per folder: the listeners that load it again once it has
 * a Markdown file, or once a broken one is fixed. Module state, so the new
 * loader made when content.config.ts changes still finds them.
 */
const waiters = new Map<string, Waiter>();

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
      // Never two loads of the folder at once.
      const previous = waiters.get(dir);
      if (previous) {
        previous.stop();
        if (previous.running) {
          await previous.running;
          // It may have stored entries parsed with an older content.config.ts,
          // which the glob loader would keep (their files are unchanged).
          context.store.clear();
        }
      }
      if (!hasMarkdown(dir, recursive)) {
        emptyCollection(context.store);
        waitForMarkdown(context, inner, dir, recursive, base);
        return;
      }
      try {
        await inner.load(context);
      } catch (error) {
        waitForMarkdown(context, inner, dir, recursive, base);
        throw error;
      }
    }
  };
}

/**
 * In `astro dev`: the glob loader watches a folder only once a load of it
 * succeeds. Until then (the folder had no Markdown file, or one with broken
 * front matter), each Markdown file added, changed or deleted in it loads it
 * again, so `astro dev` needs no restart.
 */
function waitForMarkdown(
  context: LoaderContext,
  inner: Loader,
  dir: string,
  recursive: boolean,
  base: string
): void {
  const { watcher, logger } = context;
  if (!watcher) return;
  // Only the files the glob loader reads.
  const isEntry = (file: string) => {
    const relative = path.relative(dir, file);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return false;
    const parts = relative.split(path.sep);
    return file.endsWith('.md') && (recursive || parts.length === 1) && !parts.some(isHidden);
  };
  let stopped = false;
  let again = false;
  // The events that arrive while a load runs: the glob loader's own
  // listeners get them once that load has added them.
  let arrived: [WatchEvent, string][] = [];
  const tryLoad = async () => {
    do {
      // A newer load of the folder took over.
      if (stopped) return;
      again = false;
      arrived = [];
      if (!hasMarkdown(dir, recursive)) continue;
      const added: [WatchEvent, Listener][] = [];
      const noting: typeof watcher = new Proxy(watcher, {
        get: (target, prop, receiver) =>
          prop === 'on' || prop === 'addListener'
            ? (event: WatchEvent, listener: Listener) => {
                added.push([event, listener]);
                target.on(event, listener);
                return noting;
              }
            : Reflect.get(target, prop, receiver)
      });
      try {
        await inner.load({ ...context, watcher: noting });
      } catch (error) {
        logger.error(`Could not load ${base}: ${error instanceof Error ? error.message : error}`);
        continue;
      }
      if (stopped) {
        // A newer load of the folder took over.
        for (const [event, listener] of added) watcher.off(event, listener);
        return;
      }
      stop();
      for (const [event, file] of arrived) {
        for (const [on, listener] of added) if (on === event) listener(file);
      }
      return;
    } while (again);
  };
  const listen = (event: WatchEvent) => (file: string) => {
    if (!isEntry(file)) return;
    if (waiter.running) {
      again = true;
      arrived.push([event, file]);
      return;
    }
    waiter.running = tryLoad().finally(() => {
      waiter.running = undefined;
    });
  };
  const listeners = Object.fromEntries(
    WATCH_EVENTS.map((event) => [event, listen(event)])
  ) as Record<WatchEvent, Listener>;
  const stop = () => {
    stopped = true;
    for (const event of WATCH_EVENTS) watcher.off(event, listeners[event]);
    if (waiters.get(dir) === waiter) waiters.delete(dir);
  };
  const waiter: Waiter = { stop };
  waiters.set(dir, waiter);
  watcher.add(dir);
  for (const event of WATCH_EVENTS) watcher.on(event, listeners[event]);
}
