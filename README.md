# Ever Works — Website Template (Minimal · Astro)

A lightweight, **static** general-purpose **website** starter for **marketing sites, landing
pages, and content-driven sites** — the minimal, framework-light counterpart to
[`web-template`](https://github.com/ever-works/web-template) (Next.js) and the non-directory
counterpart to
[`directory-web-minimal-template`](https://github.com/ever-works/directory-web-minimal-template).
Built with **Astro 6 + Tailwind CSS v4**, it ships a complete marketing site that builds to plain
static HTML — no runtime, no database.

> Part of the [Ever Works](https://ever.works) template family. Pick this template for a fast,
> zero-JS-by-default **Landing Page**, **Blog**, or general **Website** Work when you don't need the
> Next.js app runtime.

## What’s inside

- **Landing page** composed of ready-made sections: hero, logo cloud, features, how-it-works,
  testimonials, pricing, FAQ, and a final CTA.
- **Pages**: Home, About, Pricing, Contact (with a form), a Markdown-powered **Blog** and Markdown
  **site pages** (optionally grouped in sections), using Astro content collections.
- **One config to rebrand everything** — `apps/web/src/config/site.ts` holds all copy, navigation,
  pricing, testimonials, and footer; or read the copy, posts and pages from an Ever Works **data
  repository** at build time (`DATA_REPOSITORY`).
- **Light & dark themes** (system-aware, with a toggle), responsive layout, sitemap, and SEO meta.
- **Zero JavaScript by default** — interactivity (menu, theme, FAQ) is a few lines of inline vanilla
  JS. No framework islands, no icon dependency.

## Tech stack

| | |
|---|---|
| Framework | Astro 6 (static output) |
| Styling | Tailwind CSS v4 (via `@tailwindcss/vite`) |
| Content | Markdown via Astro content collections |
| Tooling | pnpm workspaces + Turborepo, TypeScript |

## Getting started

```bash
pnpm install
pnpm dev            # http://localhost:4321
```

Build the static site:

```bash
pnpm build          # → apps/web/dist
pnpm --filter @ever-works/web-minimal preview
```

## Customize

1. Edit **`apps/web/src/config/site.ts`** — name, tagline, nav, hero, features, pricing, FAQ, footer,
   and optionally the About page copy (`about`; without it `/about` tells the template's own story).
   Home sections are optional: a section whose list is empty (logos, features, steps,
   testimonials, pricing plans, FAQ) is not shown, links to it are dropped from the header, footer
   and hero, and `/pricing` is only built when it has plans or FAQs.
2. Adjust the design tokens (colors, radius, fonts) in **`apps/web/src/styles/global.css`** (`@theme`).
3. Add blog posts as Markdown files in **`apps/web/src/content/blog/`** (frontmatter: `title`,
   `description`, `date`, `author`). The three newest are also shown on the home page.
4. Add site pages as Markdown files in **`apps/web/src/content/pages/`** (frontmatter: `title`,
   `description`, optional numeric `order` and optional `section`). Each is published at
   `/pages/<file name>` and linked from the header (as many as fit) and the footer. Pages that
   share a `section` are grouped on a `/pages` index and in the footer, for a knowledge base or
   docs; a site whose pages have no section has no `/pages` index. (A page named `index.md` is
   served at `/pages/index` by the Docker image's nginx; a host that looks for `pages/index.html`
   before `pages/index/index.html`, as `astro preview` does, shows the `/pages` index there.)
5. Wire the contact form in **`apps/web/src/pages/contact.astro`** to your email/endpoint.

## Content from a data repository

Set **`DATA_REPOSITORY`** and the build reads the site's copy, posts and pages from that Git
repository instead of the committed files; leave it unset and nothing changes. This is how an Ever
Works Work's data repository feeds the site, with the same rules as
[`web-template`](https://github.com/ever-works/web-template): `pnpm build` and `pnpm dev` first
fetch it into `apps/web/.content/` (`apps/web/scripts/clone.cjs`), then the build reads it
(`apps/web/src/lib/data-repository.ts`).

| Variable | |
|---|---|
| `DATA_REPOSITORY` | An https clone URL (`https://github.com/<owner>/<repo>`) or `<owner>/<repo>` on GitHub (plain `http` only for `localhost`). Never put a token in it. |
| `GH_TOKEN` | A read token for a private repository on GitHub. It is only sent to `https://github.com` and never logged. |
| `EVER_WORKS_SITE_GIT_TOKEN_URL`, `EVER_WORKS_SITE_GIT_TOKEN_SECRET` | The Ever Works token broker, used instead of `GH_TOKEN` when both are set. |

They are read from the environment, else from `apps/web/.env` files (as `astro build` and `astro dev`
read them; with another `--mode` or a `vite.envDir`, set them in the environment).

What the build reads:

- **`site.yml`** (`version: 1`): the `SiteConfig` keys of `src/config/site.ts` except `url` (the
  site keeps `SITE_URL`), plus `kind` (`blog`, `website`, `knowledge-base` or `landing-page`) and
  `author` (the byline of a blog's posts). Each key it sets replaces the committed value; a key it
  leaves out, or sets with the wrong shape, keeps the committed value (and the build log says so); a
  link may not be `javascript:`, `vbscript:` or `data:`.
  `about` is the exception: without it, the About page shows the built-in story.
- **`data/<slug>/<slug>.yml`** + **`<slug>.md`**: one entry per folder (`name`, `description`,
  `updated_at`, `order`, `category`; the body in the `.md` file). A blog's entries are its posts
  (dated by `updated_at`); a website's are its pages (`/pages/<slug>`, in `order`); a knowledge base's
  are pages listed under their category's name from `categories.yml`. They replace
  `src/content/blog` (and `src/content/pages` for a website or knowledge base); a landing page has no
  posts. As on web-template, HTML written in their Markdown is shown as text, a link or image that is
  not relative, http(s), mailto, irc(s), xmpp, `tel:` or `sms:`, or that is a `javascript:`,
  `vbscript:` or `data:` URL, is emptied, quotes stay as written, and images are left as written.

When the repository cannot be fetched (unreachable, private without a token, not a URL), has no
usable `site.yml`, or holds an entry that cannot be read, the build still succeeds with the committed
files and logs why, each line starting with `[data-repository]`. The build reads the repository's
default branch; a link that points outside the checkout (or into its `.git` folder) is never read.
Build with `pnpm build` (or `pnpm dev`): it fetches the repository first. A bare `astro build` reads
only a checkout that `pnpm build` fetched for the same `DATA_REPOSITORY`.

Copy in components comes from `siteConfig` in `src/lib/site.ts` (not `src/config/site.ts`), so a new
component that shows copy should import it from there.

With the `Dockerfile`, pass `--build-arg DATA_REPOSITORY=...` and the token as a BuildKit secret:
`--secret id=gh_token,env=GH_TOKEN`, or the broker pair as `site_git_token_url` and
`site_git_token_secret`. Docker cannot see a change in the data repository itself: on a builder with
a layer cache, also pass `--build-arg DATA_REPOSITORY_REF=<commit>` (or `--no-cache-filter
builder`), or an unchanged site repository can reuse an earlier build with older content. The site's
public base URL is a build input too: `--build-arg SITE_URL=https://...`.

## Deploy

A production `Dockerfile` is included — it builds the static site and serves it with **nginx on port
`3000`**, ready for Kubernetes (the Ever Works `@ever-works/k8s-plugin`) or any static host (Vercel,
Netlify, Cloudflare Pages, etc.).

## License

Ever® Works web minimal template is open source under the [Apache License, Version 2.0](LICENSE.md). Copyright © 2026-present, Ever Co. LTD (see [NOTICE](NOTICE)).

You may use, change and distribute it, in open-source and in closed-source products, under the terms of that license.

We support the open-source community. If you're building awesome non-profit/open-source projects, we're happy to help with a free hosting option (subject to [acceptance criteria](https://github.com/ever-co/gauzy/wiki/Free-license-and-hosting-for-Non-profit-and-Open-Source-projects)). Feel free to contact us at <mailto:ever@ever.co> to make a request.
