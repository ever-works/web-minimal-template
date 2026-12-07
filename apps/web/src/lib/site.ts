import { siteConfig as committedSiteConfig, type SiteConfig } from '../config/site';
import { readSiteCopy } from './data-repository';

/**
 * The site's copy as the pages render it: `src/config/site.ts`, with the data
 * repository's `site.yml` laid over it when the build has one
 * (`DATA_REPOSITORY`, see `src/lib/data-repository.ts`). Without a data
 * repository it is `src/config/site.ts` as is.
 *
 * Each top-level key `site.yml` sets (with the right shape) replaces the
 * committed value whole; `about` follows `site.yml` (left out there, the
 * About page tells the template's own story). `url` stays the committed one
 * (`SITE_URL`). It is applied here, not in `src/config/site.ts`, because that
 * file's `siteConfig` literal is rewritten as a whole when Ever Works writes
 * a site's copy. Components import `siteConfig` from here.
 */
function withDataRepositoryCopy(config: SiteConfig): SiteConfig {
  const overlay = readSiteCopy();
  if (!overlay) return config;
  const merged: SiteConfig = { ...config, ...overlay.copy, url: config.url };
  for (const key of overlay.remove) delete merged[key];
  return merged;
}

export const siteConfig: SiteConfig = withDataRepositoryCopy(committedSiteConfig);
