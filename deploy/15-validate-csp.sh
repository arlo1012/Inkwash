#!/bin/sh
set -eu

if [ -n "${INKWASH_CSP_CONNECT_SRC:-}" ]; then
  cleaned="$(printf '%s' "$INKWASH_CSP_CONNECT_SRC" | tr -d 'A-Za-z0-9:/.?*_[] -')"
  if [ -n "$cleaned" ]; then
    echo "[inkwash-web] Invalid characters in INKWASH_CSP_CONNECT_SRC; refusing to generate nginx config." >&2
    exit 1
  fi
fi
