#!/usr/bin/env python3
"""Thin compatibility shim forwarding to standalone Node CLI (`inkwash_cli.mjs`).

All core logic lives in `@inkwash/core` + `@inkwash/cli` (single source of truth)
and is bundled into `inkwash_cli.mjs` via `pnpm --filter @inkwash/cli build`.
"""
from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path

MJS_PATH = Path(__file__).resolve().with_name("inkwash_cli.mjs")


def main() -> int:
    node = shutil.which("node")
    if not node:
        print("[ERROR] 未找到 node 运行时（需要 Node >= 20）以执行 inkwash_cli.mjs", file=sys.stderr)
        return 1
    if not MJS_PATH.is_file():
        print(f"[ERROR] 未找到打包产物：{MJS_PATH}（请在 Inkwash 仓库执行 pnpm --filter @inkwash/cli build）", file=sys.stderr)
        return 1
    os.execv(node, [node, str(MJS_PATH), *sys.argv[1:]])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
