#!/usr/bin/env bash
# Sends the browser source maps of a Pages build to Sentry, then deletes them,
# so the site never serves them (SYN-095). Run after `npm run build:cf`, before
# `wrangler pages deploy`. A failed upload warns and does not stop the deploy:
# it costs readable stack traces for this release, not the release.
set -u
dir=.vercel/output/static/_next/static
[ -d "$dir" ] || { echo "sourcemaps: no build output at $dir — run npm run build:cf first" >&2; exit 1; }

if [ -z "${SENTRY_AUTH_TOKEN:-}" ]; then
  echo "::warning::SENTRY_AUTH_TOKEN is not set: source maps were not sent to Sentry"
elif ! SENTRY_ORG=synthire SENTRY_PROJECT=synthire-frontend npx --no-install sentry sourcemap upload "$dir" \
    ${NEXT_PUBLIC_SENTRY_RELEASE:+--release "$NEXT_PUBLIC_SENTRY_RELEASE"}; then
  echo "::warning::Source maps were not sent to Sentry: stack traces of this release will be minified"
fi

find "$dir" -name '*.map' -delete
left=$(find .vercel/output/static -name '*.map' -not -path '*/_worker.js/*' | wc -l | tr -d ' ')
[ "$left" = 0 ] || { echo "sourcemaps: $left .map files are still in the site output" >&2; exit 1; }
echo "sourcemaps: none left in the site output"
