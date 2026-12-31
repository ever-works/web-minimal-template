# syntax=docker/dockerfile:1.7
# Multi-stage Dockerfile for the Ever Works general-purpose minimal website
# template (Astro + pnpm monorepo). Produces a small nginx image serving the
# static build, suitable for Kubernetes deployment via `@ever-works/k8s-plugin`.
#
#   - `deps`    → install the app's workspace dependencies.
#   - `builder` → `pnpm --filter @ever-works/web-minimal run build` → apps/web/dist.
#   - `runner`  → unprivileged nginx (uid 101) serving apps/web/dist on :3000 (matches the k8s Service targetPort).

ARG NODE_VERSION=26.12.1-alpine
ARG NGINX_VERSION=1.27-alpine

# ---- deps ------------------------------------------------------------------

FROM node:${NODE_VERSION} AS deps
WORKDIR /work
# Node 25+ no longer ships corepack (on node:26-alpine a bare `corepack enable` exits 127),
# so install it from npm first; it then activates the repo-pinned pnpm (packageManager).
RUN npm install -g corepack@0.36.0 && corepack enable
RUN apk add --no-cache libc6-compat

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json turbo.json ./
COPY apps/web/package.json ./apps/web/package.json

# Prefer the internal Verdaccio npm cache when VERDACCIO_REGISTRY is set;
# empty (e.g. a fork) falls back to public npm. Best-effort lock rewrite.
ARG VERDACCIO_REGISTRY=""
RUN if [ -n "$VERDACCIO_REGISTRY" ]; then \
        echo "registry=${VERDACCIO_REGISTRY}" >> /work/.npmrc && \
        { sed -i "s|https://registry.npmjs.org|${VERDACCIO_REGISTRY%/}|g" /work/pnpm-lock.yaml 2>/dev/null || true; }; \
    fi

RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter "@ever-works/web-minimal..."

# ---- builder ---------------------------------------------------------------

FROM node:${NODE_VERSION} AS builder
WORKDIR /work
# Node 25+ no longer ships corepack (on node:26-alpine a bare `corepack enable` exits 127),
# so install it from npm first; it then activates the repo-pinned pnpm (packageManager).
RUN npm install -g corepack@0.36.0 && corepack enable

COPY --from=deps /work/node_modules ./node_modules
COPY --from=deps /work/apps/web/node_modules ./apps/web/node_modules
COPY . .

ENV NODE_OPTIONS="--max-old-space-size=4096"

# The site's data repository, read at build time (apps/web/scripts/clone.cjs):
# an https clone URL or owner/repo. Empty = the committed content. It is a
# build-arg, so it must never carry a token.
ARG DATA_REPOSITORY=""
ENV DATA_REPOSITORY=${DATA_REPOSITORY}
# The data repository's current commit, if the builder knows it. Docker cannot
# see a change in the data repository itself, so without this a builder with a
# layer cache can reuse an earlier build of this step and ship old content;
# pass it (or build with --no-cache-filter builder) when the data changes.
# (The web-template's workflows compute it with .github/scripts/data-repository-ref.sh.)
#
# When it names a commit (the builder could read the repository), a build that
# then cannot fetch the repository FAILS instead of falling back to the
# committed content: a failed step is never cached, so no cache entry under a
# data commit ever holds a build without that data. Any other value (empty,
# `unresolved-...`) keeps the fallback.
ARG DATA_REPOSITORY_REF=""
# "true": also fail when the data repository is set but could not be fetched
# and the builder could not read it either (the committed content is then only
# a placeholder, not the site).
ARG DATA_REPOSITORY_REQUIRED=""
# The site's public base URL (canonical URLs and the sitemap). Every page is
# rendered at build time, so it is a build-arg: setting SITE_URL on the
# running container changes nothing. Empty = https://acme.com
# (apps/web/astro.config.mjs, src/config/site.ts).
ARG SITE_URL=""

# The read token for a private data repository: GH_TOKEN, and, when Ever Works
# runs the site git-token broker, its URL + this site's secret. BuildKit
# secrets: never in a layer, the image history or a build record. The data
# checkout (.content/, with its git history) is removed in the same step, so
# no layer keeps it. The builder keeps only what the site publishes (the pages
# in apps/web/dist and Astro's content cache), and the image only the pages.
RUN --mount=type=secret,id=gh_token \
    --mount=type=secret,id=site_git_token_url \
    --mount=type=secret,id=site_git_token_secret \
    sh -c 'if [ -s /run/secrets/gh_token ]; then export GH_TOKEN=$(cat /run/secrets/gh_token); fi; \
           if [ -s /run/secrets/site_git_token_url ]; then export EVER_WORKS_SITE_GIT_TOKEN_URL=$(cat /run/secrets/site_git_token_url); fi; \
           if [ -s /run/secrets/site_git_token_secret ]; then export EVER_WORKS_SITE_GIT_TOKEN_SECRET=$(cat /run/secrets/site_git_token_secret); fi; \
           pnpm --filter @ever-works/web-minimal run build; status=$?; \
           if [ "$status" -eq 0 ] && [ -n "$(printf %s "$DATA_REPOSITORY" | tr -d "[:space:]")" ] && [ ! -f apps/web/.content/.git/web-template-source.json ]; then \
             case "$DATA_REPOSITORY_REF" in \
               ""|unresolved-*) case "$DATA_REPOSITORY_REQUIRED" in true|TRUE|True|1) \
                   echo "[data-repository] DATA_REPOSITORY_REQUIRED is true and the data repository could not be fetched: failing the build." >&2; status=1 ;; esac ;; \
               *) echo "[data-repository] DATA_REPOSITORY_REF names a commit, but the build could not fetch the data repository: failing rather than caching a build without it." >&2; status=1 ;; \
             esac; \
           fi; \
           rm -rf apps/web/.content apps/web/.content.tmp-*; \
           exit $status'

# ---- runner ----------------------------------------------------------------

# nginx-unprivileged (same nginx version, same alpine base) runs as the numeric
# user 101 instead of root: the platform's k8s plugin can then enforce
# runAsNonRoot with ALL capabilities dropped. Stock nginx starts its master as
# root, which cannot write /var/cache/nginx or its pid file under a forced
# non-root uid, nor setuid its workers with no capabilities. The pid file and
# temp paths live under /tmp, and /etc/nginx is owned by 101 in this image.
FROM nginxinc/nginx-unprivileged:${NGINX_VERSION} AS runner

ARG GITHUB_REPOSITORY=""
ARG GITHUB_SHA=""
LABEL org.opencontainers.image.source="https://github.com/${GITHUB_REPOSITORY}"
LABEL org.opencontainers.image.revision="${GITHUB_SHA}"
LABEL org.opencontainers.image.title="${GITHUB_REPOSITORY}"

# Serve on 3000 so the k8s Service targetPort: 3000 matches without special-casing.
RUN cat > /etc/nginx/conf.d/default.conf <<'EOF'
server {
    listen 3000;
    server_name _;
    root /usr/share/nginx/html;
    index index.html;

    location /_astro/ {
        expires 1y;
        add_header Cache-Control "public, immutable";
        try_files $uri =404;
    }

    # Astro writes each route as <route>/index.html, so that comes first:
    # /pages/index is then the Markdown page `index` (pages/index/index.html),
    # not the /pages index (pages/index.html) that $uri.html would find.
    location / {
        try_files $uri $uri/index.html $uri.html /index.html =404;
    }

    location = /healthz {
        access_log off;
        return 200 "ok\n";
        add_header Content-Type text/plain;
    }
}
EOF

COPY --from=builder /work/apps/web/dist /usr/share/nginx/html

# Numeric, so Kubernetes `runAsNonRoot` can verify it (a named user is refused).
USER 101

EXPOSE 3000
CMD ["nginx", "-g", "daemon off;"]
