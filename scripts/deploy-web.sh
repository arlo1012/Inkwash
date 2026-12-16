#!/usr/bin/env bash
# Builds the web app and atomically publishes static assets to a target directory.
#
# Usage:
#   INKWASH_WEB_DEPLOY_DIR=/var/www/inkwash scripts/deploy-web.sh
#   SKIP_BUILD=1 INKWASH_WEB_DEPLOY_DIR=/var/www/inkwash scripts/deploy-web.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET="${INKWASH_WEB_DEPLOY_DIR:-}"

if [[ -z "$TARGET" ]]; then
  echo "[deploy-web] Please set INKWASH_WEB_DEPLOY_DIR to the target static web directory." >&2
  exit 1
fi

if [[ "${SKIP_BUILD:-}" != "1" ]]; then
  (cd "$ROOT" && pnpm --filter @inkwash/core build && pnpm --filter @inkwash/web build)
fi

DIST="$ROOT/apps/web/dist"
[[ -f "$DIST/index.html" ]] || { echo "[deploy-web] $DIST/index.html missing" >&2; exit 1; }

mkdir -p "$TARGET/assets"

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

# Optional remote edge sync (e.g. GCP Always Free VM: INKWASH_EDGE_RSYNC_TARGET="jiahang@34.3.99.43:/var/www/inkwash/")
EDGE_TARGET="${INKWASH_EDGE_RSYNC_TARGET:-}"
if [[ -n "$EDGE_TARGET" ]]; then
  EDGE_SSH="${INKWASH_EDGE_RSYNC_SSH:-ssh -i $HOME/.ssh/google_compute_engine -o StrictHostKeyChecking=no -o UserKnownHostsFile=$HOME/.ssh/google_compute_known_hosts}"
  rsync -az --delete -e "$EDGE_SSH" "$DIST/" "$EDGE_TARGET"
  echo "[deploy-web] synced static assets to $EDGE_TARGET"
fi
