// Fetches the site's data repository (DATA_REPOSITORY) into .content/ before
// `astro build` and `astro dev` (the `prebuild` / `predev` scripts), so the
// build reads its copy, posts and pages from there (src/lib/data-repository.ts).
// The same script as the web-template's (apps/web/scripts/clone.cjs), except
// for how it reads the .env files.
//
// It never fails the build: when DATA_REPOSITORY is unset, is not a git URL or
// cannot be fetched, it removes .content/, says why, and the build uses the
// committed files (src/config/site.ts, src/content/blog, src/content/pages).
//
// Variables (see .env.example):
//   DATA_REPOSITORY  https clone URL, or `owner/repo` on GitHub. Never put a
//                    token in it: it is a build argument, not a secret.
//                    (Plain http is accepted for localhost only, for tests.)
//   GH_TOKEN         read token for a private repository on GitHub; it is only
//                    ever sent to https://github.com and never logged.
//   EVER_WORKS_SITE_GIT_TOKEN_URL + EVER_WORKS_SITE_GIT_TOKEN_SECRET
//                    the Ever Works token broker, used instead of GH_TOKEN
//                    when both are set.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const util = require('node:util');
const git = require('isomorphic-git');
const http = require('isomorphic-git/http/node');
const { resolveSiteGitToken, isGitHubRemote, gitHubOnlyOnAuth } = require('./site-git-token.cjs');

const APP_DIR = path.join(__dirname, '..');
const CONTENT_DIR = path.join(APP_DIR, '.content');
/**
 * Written into the checkout's `.git` folder once a fetch is complete: the
 * build reads `.content/` only when this names the current DATA_REPOSITORY
 * (src/lib/data-repository.ts), so a checkout left by an earlier build, or by a
 * build of another repository, is never read as the current one.
 */
const SOURCE_MARKER = path.join('.git', 'web-template-source.json');
/** A fetch that hangs must not hold the build: give up after three minutes. */
const FETCH_TIMEOUT_MS = 3 * 60 * 1000;
const PREFIX = '[data-repository]';

/**
 * The .env files `astro build` / `astro dev` read, in Vite's order (`.env`,
 * `.env.local`, `.env.<mode>`, `.env.<mode>.local`, a later file winning),
 * for the variables the environment does not set. src/lib/data-repository.ts
 * reads DATA_REPOSITORY the same way, so both see the same value. (Unlike
 * Vite, no `${VAR}` expansion.)
 */
function loadEnvFiles(dir, mode) {
  const values = {};
  for (const name of ['.env', '.env.local', `.env.${mode}`, `.env.${mode}.local`]) {
    try {
      Object.assign(values, util.parseEnv(fs.readFileSync(path.join(dir, name), 'utf8')));
    } catch {
      // No such file (or one that cannot be read): the next one.
    }
  }
  for (const [key, value] of Object.entries(values)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}
loadEnvFiles(APP_DIR, process.env.npm_lifecycle_event === 'predev' ? 'development' : 'production');

const raw = (process.env.DATA_REPOSITORY || '').trim();
/** Text that must never reach the log, and what to print instead. */
const redactions = new Map();

function scrub(text) {
  let out = String(text);
  for (const [secret, replacement] of redactions) {
    if (secret) out = out.split(secret).join(replacement);
  }
  // Credentials written into any URL.
  return out.replace(/\/\/[^/\s@]+@/g, '//***@');
}

function info(message) {
  console.log(`${PREFIX} ${scrub(message)}`);
}

function warn(message) {
  console.warn(`${PREFIX} ${scrub(message)}`);
}

/** Best effort: a folder that cannot be removed (held open on Windows) is reported, not fatal. */
function remove(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true });
    return true;
  } catch (error) {
    warn(`Could not remove ${path.relative(APP_DIR, target)} (${reason(error)}).`);
    return false;
  }
}

/**
 * No checkout for the build to read. The marker goes first: if the folder
 * itself cannot be removed, the build still does not read it.
 */
function removeCheckout() {
  remove(path.join(CONTENT_DIR, SOURCE_MARKER));
  remove(CONTENT_DIR);
}

/**
 * Wait without an event loop (a few hundred milliseconds at most, between
 * rename attempts).
 */
function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Rename, retried for a moment: on Windows an antivirus or the indexer often
 * holds freshly written files briefly (EPERM / EBUSY / EACCES).
 */
function renameWithRetry(from, to) {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      if (attempt >= 10 || !['EPERM', 'EBUSY', 'EACCES'].includes(error && error.code)) throw error;
      pause(200);
    }
  }
}

/** Staging folders left by an interrupted fetch. */
function removeStaging() {
  let names = [];
  try {
    names = fs.readdirSync(APP_DIR).filter((name) => name.startsWith('.content.tmp-'));
  } catch {
    // Nothing to clean.
  }
  for (const name of names) remove(path.join(APP_DIR, name));
}

/** What the build compares with the marker: a hash, so the file holds no URL. */
function sourceId(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/**
 * An https clone URL for DATA_REPOSITORY (`owner/repo` and
 * `git@github.com:owner/repo` mean GitHub), or null when it names none.
 */
function cloneUrl(value) {
  if (/^https:\/\//i.test(value)) return value;
  if (/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\//i.test(value)) return value;
  const ssh = /^git@github\.com:([\w.-]+\/[\w.-]+?)(?:\.git)?$/i.exec(value);
  if (ssh) return `https://github.com/${ssh[1]}`;
  if (/^[\w.-]+\/[\w.-]+$/.test(value)) return `https://github.com/${value}`;
  return null;
}

/** Host and path only: no credentials, query or fragment. */
function describe(url) {
  try {
    const { host, pathname } = new URL(url);
    return `${host}${pathname}`;
  } catch {
    return 'the data repository';
  }
}

function reason(error) {
  if (!error) return 'unknown error';
  const code = error.code || error.name;
  const message = error.message || String(error);
  return code && !message.startsWith(code) ? `${code}: ${message}` : message;
}

/** This run's staging folder, and whether its fetch is complete (in .content/). */
const staging = `${CONTENT_DIR}.tmp-${process.pid}`;
let fetched = false;

// Never fail the build over the data repository, whatever goes wrong.
function giveUp(error) {
  remove(staging);
  if (fetched) {
    // A late error after a complete fetch: keep the checkout.
    warn(`Ignoring an error after the fetch completed (${reason(error)}).`);
  } else {
    removeCheckout();
    warn(`Data repository step failed (${reason(error)}): building with the committed content.`);
  }
  process.exit(0);
}
process.on('uncaughtException', giveUp);
process.on('unhandledRejection', giveUp);

async function main() {
  removeStaging();
  // Whatever happens next, no checkout from an earlier build survives it.
  removeCheckout();
  if (!raw) {
    info('DATA_REPOSITORY is not set: building with the committed content.');
    return;
  }
  const url = cloneUrl(raw);
  if (!url) {
    warn(
      'DATA_REPOSITORY is neither an https clone URL nor owner/repo: building with the committed content.'
    );
    return;
  }
  // A full URL may carry credentials or a query: print it as host + path.
  if (raw.includes('://')) redactions.set(raw, describe(url));

  const token = await resolveSiteGitToken();
  redactions.set(token, '***');
  if (token && !isGitHubRemote(url)) {
    warn('DATA_REPOSITORY is not a plain https://github.com URL: the token is not sent to it.');
  }

  // Into a fresh folder, moved into place only once complete, so a failed or
  // interrupted fetch never leaves a half checkout for the build to read.
  let done = false;
  const timer = setTimeout(() => {
    if (done) process.exit(0);
    remove(staging);
    removeCheckout();
    warn(
      `Fetching ${describe(url)} took over ${FETCH_TIMEOUT_MS / 1000}s: building with the committed content.`
    );
    process.exit(0);
  }, FETCH_TIMEOUT_MS);
  timer.unref();

  try {
    await git.clone({
      fs,
      http,
      url,
      dir: staging,
      singleBranch: true,
      depth: 1,
      noTags: true,
      onAuth: token ? gitHubOnlyOnAuth(token) : undefined
    });
    const commit = await git.resolveRef({ fs, dir: staging, ref: 'HEAD' });
    fs.writeFileSync(
      path.join(staging, SOURCE_MARKER),
      JSON.stringify({ source: sourceId(raw), commit })
    );
    renameWithRetry(staging, CONTENT_DIR);
    fetched = true;
    info(`Fetched ${describe(url)} at ${commit.slice(0, 12)} into .content/.`);
  } catch (error) {
    remove(staging);
    removeCheckout();
    // GitHub answers 401 (or 404) for a private repository fetched without a token.
    const status = error && error.data && error.data.statusCode;
    const hint =
      !token && [401, 403, 404].includes(status) ? '; for a private repository set GH_TOKEN' : '';
    warn(
      `Could not fetch ${describe(url)} (${reason(error)})${hint}: building with the committed content.`
    );
  } finally {
    done = true;
    clearTimeout(timer);
  }
}

main().catch(giveUp);
