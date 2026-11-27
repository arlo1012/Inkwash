#!/usr/bin/env bash
# Builds the web app and publishes it to the Nginx site on https://studio.example.test.
# Nginx serves these static files directly and proxies /api to the gateway (127.0.0.1:18381);
# see /etc/nginx/conf.d/inkwash.conf.
#
#   scripts/deploy-web.sh            # build + publish
#   SKIP_BUILD=1 scripts/deploy-web.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET="${DEAI_WEB_DEPLOY_DIR:-/var/www/inkwash}"

if [[ "${SKIP_BUILD:-}" != "1" ]]; then
  (cd "$ROOT" && pnpm --filter @deai-studio/core build && pnpm --filter @deai-studio/web build)
fi

DIST="$ROOT/apps/web/dist"
[[ -f "$DIST/index.html" ]] || { echo "[deploy-web] $DIST/index.html missing" >&2; exit 1; }

# Assets first (hashed names, safe to add), index.html last so no page references missing files.
rsync -a "$DIST/assets/" "$TARGET/assets/"
rsync -a --exclude 'assets/' --exclude 'index.html' "$DIST/" "$TARGET/"
cp "$DIST/index.html" "$TARGET/index.html.tmp" && mv "$TARGET/index.html.tmp" "$TARGET/index.html"

# Drop assets no longer referenced, keeping the previous ones for 1 day for open tabs.
find "$TARGET/assets" -type f -mtime +1 -print0 | while IFS= read -r -d '' f; do
  name="$(basename "$f")"
  [[ -e "$DIST/assets/$name" ]] || rm -f "$f"
done

echo "[deploy-web] published $(du -sh "$TARGET" | cut -f1) to $TARGET"
