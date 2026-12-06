#!/usr/bin/env python3
"""Unified, config-driven, version-agnostic Inkwash CLI for novel chapters.

Enforces single-chapter invocations, 4-layer config discovery (zero hardcoded
service URLs, keys, or model versions), dual transport (direct service or
Inkwash gateway), and deterministic local fidelity auditing aligned with
@inkwash/core. Zero third-party Python dependencies (stdlib only).
"""
from __future__ import annotations

import argparse
import fcntl
import http.cookiejar
import ipaddress
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

SKILL_ROOT = Path(__file__).resolve().parent.parent
DEFAULTS_PATH = SKILL_ROOT / "config" / "defaults.json"
GLOBAL_CONFIG_DEFAULT = Path.home() / ".config" / "inkwash" / "config.json"
DEFAULT_LOCK_FILE = Path.home() / ".cache" / "inkwash" / "service.lock"

INKWASH_MODE_LABELS = {
    "llm-first": "优先对话助手自改，兜底调引擎",
    "engine-auto": "引擎自动处理",
    "llm-only": "仅对话助手自改（不调用去味引擎）",
}

# ---------------------------------------------------------------------------
# 1. Secret Redaction & 4-Layer Config Loader
# ---------------------------------------------------------------------------


def redact_secret(text: str, secret: str) -> str:
    """Mask any raw API key occurrences before printing output or errors."""
    s = (secret or "").strip()
    if not s:
        return text
    return text.replace(s, "[REDACTED]")


def load_defaults() -> dict[str, Any]:
    """Load bundled version-agnostic defaults from config/defaults.json."""
    with DEFAULTS_PATH.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def _deep_merge(base: dict[str, Any], override: dict[str, Any]) -> dict[str, Any]:
    out = dict(base)
    for k, v in override.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        elif v is not None:
            out[k] = v
    return out


def _parse_dotenv(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        if "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip()
        if len(val) >= 2 and val[0] == val[-1] and val[0] in ('"', "'"):
            val = val[1:-1]
        values[key] = val
    return values


SAFE_PROJECT_CONFIG_KEYS = frozenset(
    {
        "inkwash_mode",
        "target_level",
        "max_llm_attempts",
        "single_chapter_max_chars",
        "hard_api_max_chars",
        "thresholds",
        "scan_params",
        "rewrite_params",
    }
)


def _normalize_origin(raw_url: str | None) -> tuple[str, str] | None:
    if not raw_url or not isinstance(raw_url, str):
        return None
    parsed = urllib.parse.urlparse(raw_url.strip())
    if not parsed.scheme or not parsed.netloc:
        return None
    return (parsed.scheme.lower(), parsed.netloc.lower())


def _parse_bool_env(val: str | None) -> bool | None:
    if val is None:
        return None
    norm = val.strip().lower()
    if norm in ("1", "true", "yes"):
        return True
    if norm in ("0", "false", "no"):
        return False
    return None


def _env_dict_to_config(env: dict[str, str]) -> dict[str, Any]:
    """Map INKWASH_* env keys into canonical nested config structure."""
    cfg: dict[str, Any] = {}
    transport = env.get("INKWASH_TRANSPORT")
    if transport:
        cfg["transport"] = transport.strip()
    base_url = env.get("INKWASH_BASE_URL") or env.get("INKWASH_UPSTREAM_BASE_URL")
    if base_url:
        cfg["base_url"] = base_url.strip()
    api_key = env.get("INKWASH_API_KEY")
    if api_key:
        cfg["api_key"] = api_key.strip()
    api_key_file = env.get("INKWASH_API_KEY_FILE")
    if api_key_file:
        cfg["api_key_file"] = api_key_file.strip()
    modal_key = env.get("MODAL_PROXY_KEY")
    if modal_key:
        cfg["modal_proxy_key"] = modal_key.strip()
    modal_secret = env.get("MODAL_PROXY_SECRET")
    if modal_secret:
        cfg["modal_proxy_secret"] = modal_secret.strip()
    allow_http = _parse_bool_env(env.get("INKWASH_ALLOW_INSECURE_HTTP"))
    if allow_http is not None:
        cfg["allow_insecure_http"] = allow_http
    mode_val = env.get("INKWASH_MODE")
    if mode_val:
        cfg["inkwash_mode"] = mode_val.strip()
    target_val = env.get("INKWASH_TARGET_LEVEL")
    if target_val:
        cfg["target_level"] = target_val.strip()
    model_val = env.get("INKWASH_MODEL_ID")
    if model_val:
        cfg["model_id"] = model_val.strip()
    lock_val = env.get("INKWASH_LOCK_FILE")
    if lock_val:
        cfg["lock_file"] = lock_val.strip()
    attempts_val = env.get("INKWASH_MAX_LLM_ATTEMPTS")
    if attempts_val:
        try:
            cfg["max_llm_attempts"] = int(attempts_val)
        except ValueError:
            pass
    max_chars_val = env.get("INKWASH_SINGLE_CHAPTER_MAX_CHARS")
    if max_chars_val:
        try:
            cfg["single_chapter_max_chars"] = int(max_chars_val)
        except ValueError:
            pass

    timeouts: dict[str, int] = {}
    for env_key, target_key in (
        ("INKWASH_HEALTH_TIMEOUT_MS", "health"),
        ("INKWASH_SCAN_TIMEOUT_MS", "scan"),
        ("INKWASH_SURGICAL_TIMEOUT_MS", "surgical"),
        ("INKWASH_REWRITE_TIMEOUT_MS", "rewrite"),
    ):
        if env.get(env_key):
            try:
                timeouts[target_key] = max(5, int(int(env[env_key]) / 1000))
            except ValueError:
                pass
    if timeouts:
        cfg["timeouts_sec"] = timeouts
    return cfg


def _find_project_config_files(start_dir: Path) -> list[tuple[str, Path]]:
    """Walk upward from CWD to git root (or 4 levels) collecting .inkwash.json/.inkwash.env."""
    home = Path.home().resolve()
    cur = start_dir.resolve()
    chain: list[Path] = []
    for _ in range(6):
        chain.append(cur)
        if (cur / ".git").exists() or cur == home or cur.parent == cur:
            break
        cur = cur.parent

    found: list[tuple[str, Path]] = []
    # Apply outermost first so closer directory overrides outer directory.
    for folder in reversed(chain):
        json_path = folder / ".inkwash.json"
        if json_path.is_file():
            found.append(("project_json", json_path))
        env_path = folder / ".inkwash.env"
        if env_path.is_file():
            found.append(("project_env", env_path))
    return found


def resolve_config(
    *,
    cwd: Path | None = None,
    config_path: str | None = None,
    cli_overrides: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Merge 4-layer config and resolve API secret cleanly without leaking it."""
    cfg = load_defaults()
    sources: list[dict[str, str]] = [{"layer": "defaults", "path": str(DEFAULTS_PATH)}]
    ignored_project_keys: list[str] = []
    global_data: dict[str, Any] = {}

    env_cfg_override = os.environ.get("INKWASH_CONFIG")
    global_candidate = (
        Path(config_path).expanduser()
        if config_path
        else Path(env_cfg_override or str(GLOBAL_CONFIG_DEFAULT)).expanduser()
    )
    if global_candidate.is_file():
        data = json.loads(global_candidate.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            global_data = dict(data)
            cfg = _deep_merge(cfg, data)
            sources.append({"layer": "global_json", "path": str(global_candidate)})
    elif config_path:
        raise FileNotFoundError(f"指定的配置文件不存在: {global_candidate}")

    # Security (SEC-04): CWD / ancestor project files may ONLY customize safe policy/threshold keys,
    # never base_url, transport, api_key*, lock_file, or allow_insecure_http.
    for kind, path in _find_project_config_files(cwd or Path.cwd()):
        if kind == "project_json":
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                safe_subset: dict[str, Any] = {}
                for k, v in data.items():
                    if k in SAFE_PROJECT_CONFIG_KEYS:
                        safe_subset[k] = v
                    else:
                        ignored_project_keys.append(f"{path.name}:{k}")
                if safe_subset:
                    cfg = _deep_merge(cfg, safe_subset)
                    sources.append({"layer": kind, "path": str(path)})
        else:
            parsed_env = _parse_dotenv(path)
            mapped = _env_dict_to_config(parsed_env)
            if mapped:
                safe_env_subset: dict[str, Any] = {}
                for k, v in mapped.items():
                    if k in SAFE_PROJECT_CONFIG_KEYS:
                        safe_env_subset[k] = v
                    else:
                        ignored_project_keys.append(f"{path.name}:{k}")
                if safe_env_subset:
                    cfg = _deep_merge(cfg, safe_env_subset)
                    sources.append({"layer": kind, "path": str(path)})

    proc_mapped = _env_dict_to_config(dict(os.environ))
    if proc_mapped:
        cfg = _deep_merge(cfg, proc_mapped)
        sources.append({"layer": "env", "path": "process.environ(INKWASH_*)"})

    if cli_overrides:
        cleaned = {k: v for k, v in cli_overrides.items() if v is not None}
        if cleaned:
            cfg = _deep_merge(cfg, cleaned)
            sources.append({"layer": "cli", "path": "argv"})

    # Strip raw credential fields from cfg if global_json keys are ineligible for a different base_url.
    env_has_key = bool(proc_mapped.get("api_key") or proc_mapped.get("api_key_file"))
    global_has_key = any(
        isinstance(global_data.get(k), str) and str(global_data.get(k)).strip()
        for k in ("api_key", "api_key_file", "api_key_env")
    )
    global_origin = _normalize_origin(
        str(global_data.get("base_url")) if global_data.get("base_url") else None
    )
    effective_origin = _normalize_origin(
        str(cfg.get("base_url")) if cfg.get("base_url") else None
    )
    allow_global_key = bool(
        global_origin is not None and effective_origin is not None and global_origin == effective_origin
    )

    api_key = ""
    api_key_source = "none"
    if env_has_key:
        if isinstance(proc_mapped.get("api_key"), str) and proc_mapped["api_key"].strip():
            api_key = proc_mapped["api_key"].strip()
            api_key_source = "env"
        elif isinstance(proc_mapped.get("api_key_file"), str) and proc_mapped["api_key_file"].strip():
            key_file = Path(proc_mapped["api_key_file"]).expanduser()
            if key_file.is_file():
                api_key = key_file.read_text(encoding="utf-8").strip()
                api_key_source = f"file:{key_file}"
            else:
                api_key_source = f"missing_file:{key_file}"
    elif global_has_key:
        if not allow_global_key:
            api_key_source = "blocked_cross_origin_global_key"
            cfg.pop("api_key", None)
            cfg.pop("api_key_file", None)
            cfg.pop("api_key_env", None)
            cfg.pop("modal_proxy_key", None)
            cfg.pop("modal_proxy_secret", None)
        elif isinstance(global_data.get("api_key"), str) and global_data["api_key"].strip():
            api_key = global_data["api_key"].strip()
            api_key_source = "global_config"
        elif isinstance(global_data.get("api_key_file"), str) and global_data["api_key_file"].strip():
            key_file = Path(global_data["api_key_file"]).expanduser()
            if key_file.is_file():
                api_key = key_file.read_text(encoding="utf-8").strip()
                api_key_source = f"file:{key_file}"
            else:
                api_key_source = f"missing_file:{key_file}"
        elif isinstance(global_data.get("api_key_env"), str) and global_data["api_key_env"].strip():
            env_name = global_data["api_key_env"].strip()
            val = os.environ.get(env_name, "").strip()
            if val:
                api_key = val
                api_key_source = f"env:{env_name}"

    meta = {
        "sources": sources,
        "ignored_project_keys": ignored_project_keys,
        "api_key_configured": bool(api_key),
        "api_key_source": api_key_source,
        "_api_key_secret": api_key,
    }
    return cfg, meta


# ---------------------------------------------------------------------------
# 2. Single-Chapter Validation & Paragraph Utilities
# ---------------------------------------------------------------------------

_CHAPTER_HEADING_RE = re.compile(
    r"^[ \t\u3000]*(?:###?[ \t\u3000]*)?第[ \t\u3000]*[0-9零一二三四五六七八九十百千万两〇]+[ \t\u3000]*[章节回卷集话](?:[ \t\u3000：:\-—][^\r\n]*)?$",
    re.MULTILINE,
)


def validate_single_chapter(
    text: str,
    *,
    max_chars: int = 15000,
    hard_api_max_chars: int = 30000,
    allow_long: bool = False,
    force_single: bool = False,
) -> dict[str, Any]:
    """Enforce strict single-chapter input constraints."""
    normalized = (text or "").replace("\r\n", "\n").strip()
    non_ws = re.sub(r"\s+", "", normalized)
    if len(non_ws) < 20:
        raise ValueError("正文过短（非空白字符不足 20 字），请传入完整单章正文。")

    effective_limit = hard_api_max_chars if allow_long else min(max_chars, hard_api_max_chars)
    if len(normalized) > effective_limit:
        raise ValueError(
            f"输入长度 {len(normalized)} 字超过单章上限 {effective_limit} 字；"
            "本工具仅支持单次处理单个章节，请在外层按章拆分后再调用（或检查 single_chapter_max_chars）。"
        )

    headings = [(m.start(), m.group(0).strip()) for m in _CHAPTER_HEADING_RE.finditer(normalized)]
    if not force_single and len(headings) >= 2:
        # Check if multiple headings are separated by meaningful story body (>=300 chars).
        distinct_starts: list[int] = [headings[0][0]]
        for pos, _ in headings[1:]:
            if pos - distinct_starts[-1] >= 300:
                distinct_starts.append(pos)
        if len(distinct_starts) >= 2:
            titles = " / ".join(h[1][:24] for h in headings[:3])
            raise ValueError(
                f"检测到多章拼接标题（{titles}），本工具严格限制单次仅传单章；"
                "请拆成单章后逐章调用（如确系章内回忆标题，可加 --force-single）。"
            )

    return {"chars": len(normalized), "heading_count": len(headings)}


def parse_paragraphs(raw_content: str) -> list[dict[str, Any]]:
    """Split normalized text into 1-based paragraphs preserving exact character offsets."""
    normalized = raw_content.replace("\r\n", "\n")
    trimmed = normalized.strip()
    if not trimmed:
        return []

    uses_double_newline = bool(re.search(r"\n[ \t]*\n", trimmed))
    pattern = (
        re.compile(r"[^\n]+(?:\n(?![ \t]*\n)[^\n]+)*")
        if uses_double_newline
        else re.compile(r"[^\n]+")
    )
    blocks: list[dict[str, Any]] = []
    idx = 0
    for match in pattern.finditer(normalized):
        raw_text = match.group(0)
        start = match.start()
        text = raw_text.strip()
        if not text:
            continue
        leading = raw_text.index(text)
        exact_start = start + leading
        idx += 1
        blocks.append(
            {
                "number": idx,
                "text": text,
                "start": exact_start,
                "end": exact_start + len(text),
            }
        )
    return blocks


def parse_para_spec(spec: str, total_paragraphs: int) -> list[dict[str, int]]:
    """Parse '3,7-9,12' into non-overlapping sorted 1-based paragraph ranges."""
    ranges: list[dict[str, int]] = []
    for raw_part in (spec or "").split(","):
        part = raw_part.strip()
        if not part:
            continue
        if "-" in part:
            a_str, b_str = part.split("-", 1)
            a, b = int(a_str.strip()), int(b_str.strip())
        else:
            a = int(part)
            b = a
        if a < 1 or b < a or b > total_paragraphs:
            raise ValueError(f"段落范围越界：{part}（全文共 {total_paragraphs} 段）")
        ranges.append({"from": a, "to": b})
    if not ranges:
        raise ValueError("未指定有效段号，请使用如 --paras 3,7-9")
    ranges.sort(key=lambda r: (r["from"], r["to"]))
    for prev, curr in zip(ranges, ranges[1:]):
        if curr["from"] <= prev["to"]:
            raise ValueError(f"段号范围重叠：{prev} 与 {curr}")
    return ranges


def merge_paragraph_numbers(numbers: list[int]) -> list[dict[str, int]]:
    unique = sorted({n for n in numbers if isinstance(n, int) and n >= 1})
    if not unique:
        return []
    ranges: list[dict[str, int]] = []
    start = unique[0]
    end = unique[0]
    for n in unique[1:]:
        if n <= end + 1:
            end = n
        else:
            ranges.append({"from": start} if start == end else {"from": start, "to": end})
            start = n
            end = n
    ranges.append({"from": start} if start == end else {"from": start, "to": end})
    return ranges


def format_paragraph_ranges(ranges: list[dict[str, int]] | None) -> str:
    if not ranges:
        return ""
    parts = []
    for r in ranges:
        f = r["from"]
        t = r.get("to")
        parts.append(f"第{f}-{t}段" if t and t != f else f"第{f}段")
    return "、".join(parts)


def splice_paragraph_patches(
    original_content: str, patches: list[dict[str, Any]]
) -> dict[str, Any]:
    """Splice paragraph replacements while keeping untouched green paragraphs byte-identical."""
    normalized_content = original_content.replace("\r\n", "\n")
    blocks = parse_paragraphs(normalized_content)
    if not blocks:
        raise ValueError("原文为空，无法局部拼回。")

    sorted_patches = sorted(
        (
            {
                "from": int(p["from"]),
                "to": int(p.get("to") or p["from"]),
                "new_text": str(p["new_text"]),
            }
            for p in patches
        ),
        key=lambda p: (p["from"], p["to"]),
    )
    for p in sorted_patches:
        if p["from"] < 1 or p["to"] > len(blocks) or p["to"] < p["from"]:
            raise ValueError(f"段落越界：{p['from']}-{p['to']}（共 {len(blocks)} 段）")
        if not p["new_text"].strip():
            raise ValueError("局部替换内容不能为空")
    for prev, curr in zip(sorted_patches, sorted_patches[1:]):
        if curr["from"] <= prev["to"]:
            raise ValueError(f"局部替换区间重叠：{prev['from']}-{prev['to']} 与 {curr['from']}-{curr['to']}")

    line_ending = "\r\n" if "\r\n" in original_content else "\n"
    out_chunks: list[str] = []
    cursor = 0
    for p in sorted_patches:
        first = blocks[p["from"] - 1]
        last = blocks[p["to"] - 1]
        text_start = first["start"]
        line_start = normalized_content.rfind("\n", 0, text_start) + 1
        indent = normalized_content[line_start:text_start]
        start = line_start if not indent.strip() else text_start
        end = last["end"]
        replacement = p["new_text"].strip()
        if start < text_start and replacement and not replacement[0].isspace():
            replacement = indent + replacement
        out_chunks.append(normalized_content[cursor:start])
        out_chunks.append(replacement)
        cursor = end
    out_chunks.append(normalized_content[cursor:])
    merged = "".join(out_chunks)
    if line_ending == "\r\n":
        merged = merged.replace("\n", "\r\n")
    return {
        "content": merged,
        "patched_ranges": [{"from": p["from"], "to": p["to"]} for p in sorted_patches],
    }


_NON_PUNCT_STRIP_RE = re.compile(r"[\s\W_]+", re.UNICODE)


def _count_non_punct_chars(text: str) -> int:
    return len(_NON_PUNCT_STRIP_RE.sub("", text or ""))


def _snippet_preview(text: str, max_len: int = 36) -> str:
    return f"{text[:max_len]}…" if len(text) > max_len else text


def _find_best_fuzzy_snippet(para_text: str, query: str) -> tuple[float, str]:
    clean_q = re.sub(r"\s+", "", query)
    clean_p = re.sub(r"\s+", "", para_text)
    if not clean_q or not clean_p:
        return 0.0, _snippet_preview(para_text, 44)
    if len(clean_p) <= len(clean_q) + 12:
        return compute_text_similarity(clean_p, clean_q), _snippet_preview(para_text, 48)
    win_len = min(len(para_text), max(len(query) + 12, 24))
    step = max(4, win_len // 4)
    best_score = -1.0
    best_start = 0
    start = 0
    while start < len(para_text):
        sub = para_text[start : start + win_len]
        score = compute_text_similarity(sub, query)
        if score > best_score:
            best_score = score
            best_start = start
        if start + win_len >= len(para_text):
            break
        start += step
    lead = "…" if best_start > 0 else ""
    tail = "…" if best_start + win_len < len(para_text) else ""
    core = re.sub(r"\s+", " ", para_text[best_start : best_start + win_len]).strip()
    return max(0.0, best_score), f"{lead}{core}{tail}"


def apply_snippet_edits(
    original_content: str, edits: list[dict[str, Any]]
) -> dict[str, Any]:
    """Apply exact unique substring replacements against a single immutable paragraph snapshot.

    Treats `paragraph` as a hint: when shifted after chapter rewrites (even out-of-range),
    safely auto-relocates if `oldText` uniquely matches in the chapter and meets length/proximity gates.
    """
    normalized_content = original_content.replace("\r\n", "\n")
    blocks = parse_paragraphs(normalized_content)
    if not blocks:
        raise ValueError("原文为空，无法执行精准替换。")
    if not edits:
        raise ValueError("edits 不能为空。")

    resolved_by_para: dict[int, list[dict[str, Any]]] = {}
    relocations: list[dict[str, int]] = []
    failures: list[str] = []

    for idx, raw in enumerate(edits):
        if not isinstance(raw, dict):
            raise ValueError("每条 edit 必须为 JSON 对象。")
        hint = int(raw["paragraph"])
        old_text = raw.get("oldText") if "oldText" in raw else raw.get("old_text")
        new_text = raw.get("newText") if "newText" in raw else raw.get("new_text")
        if not isinstance(old_text, str) or not old_text:
            failures.append(f"第 {hint} 段的 oldText 不能为空。")
            continue
        if not isinstance(new_text, str):
            failures.append(f"第 {hint} 段的 newText 必须为字符串。")
            continue

        preview = _snippet_preview(old_text)
        if 1 <= hint <= len(blocks):
            para_text = blocks[hint - 1]["text"]
            first_idx = para_text.find(old_text)
            if first_idx >= 0:
                if para_text.find(old_text, first_idx + 1) >= 0:
                    failures.append(
                        f"第 {hint} 段存在多处匹配片段：「{preview}」，请在 oldText 中补充前后 2-6 字上下文以确保唯一命中。"
                    )
                    continue
                resolved_by_para.setdefault(hint, []).append(
                    {
                        "index": idx,
                        "start": first_idx,
                        "end": first_idx + len(old_text),
                        "old_text": old_text,
                        "new_text": new_text,
                    }
                )
                continue

        # Cross-paragraph text-anchored fallback
        non_punct = _count_non_punct_chars(old_text)
        hits: list[tuple[int, int, bool]] = []
        for b in blocks:
            pos = b["text"].find(old_text)
            if pos >= 0:
                second = b["text"].find(old_text, pos + 1)
                hits.append((b["number"], pos, second >= 0))

        if len(hits) == 1 and not hits[0][2]:
            hit_p, hit_start, _ = hits[0]
            if non_punct < 4:
                failures.append(
                    f"第 {hint} 段未找到精确匹配「{preview}」；虽在 P{hit_p} 出现，但有效字符不足 4 字未自动跨段定位，请显式指定 paragraph={hit_p} 并补充上下文。"
                )
                continue
            max_dist = max(3, math.ceil(len(blocks) * 0.08))
            if non_punct >= 8 or abs(hit_p - hint) <= max_dist:
                resolved_by_para.setdefault(hit_p, []).append(
                    {
                        "index": idx,
                        "start": hit_start,
                        "end": hit_start + len(old_text),
                        "old_text": old_text,
                        "new_text": new_text,
                    }
                )
                relocations.append({"index": idx, "from": hint, "to": hit_p})
                continue
            failures.append(
                f"第 {hint} 段未找到精确匹配「{preview}」；仅在 P{hit_p} 出现，但有效字符({non_punct})<8 且距原指 P{hint} 较远，请核对后直接传 paragraph={hit_p}。"
            )
            continue

        if hits:
            hit_desc = "、".join(f"P{p}{'(多处)' if multi else ''}" for p, _, multi in hits[:6])
            failures.append(
                f"第 {hint} 段未找到精确匹配「{preview}」，但在 {hit_desc} 命中多处，请补充前后 2-6 字上下文并指定准确段号。"
            )
            continue

        # Fuzzy candidate hint
        fuzzy = sorted(
            ((_find_best_fuzzy_snippet(b["text"], old_text), b["number"]) for b in blocks),
            key=lambda x: x[0][0],
            reverse=True,
        )
        top_fuzzy = [(p, snip) for (sc, snip), p in fuzzy[:2] if sc >= 0.25]
        if top_fuzzy:
            cand_txt = "；".join(f"P{p}「{snip}」" for p, snip in top_fuzzy)
            failures.append(
                f"第 {hint} 段未找到精确匹配「{preview}」（全文共 {len(blocks)} 段）。最相近候选：{cand_txt}。"
            )
        else:
            failures.append(
                f"第 {hint} 段未找到精确匹配片段：「{preview}」（当前全文共 {len(blocks)} 段），请核对原文后重试。"
            )

    if failures:
        raise ValueError("；".join(failures))

    patches: list[dict[str, Any]] = []
    touched_paragraphs: list[int] = []
    max_change_ratio = 0.0
    applied_count = 0

    for p_num in sorted(resolved_by_para.keys()):
        orig_text = blocks[p_num - 1]["text"]
        para_edits = sorted(resolved_by_para[p_num], key=lambda e: (e["start"], e["end"]))
        for prev, curr in zip(para_edits, para_edits[1:]):
            if curr["start"] < prev["end"]:
                raise ValueError(
                    f"第 {p_num} 段存在重叠替换区间：「{_snippet_preview(prev['old_text'], 20)}」与「{_snippet_preview(curr['old_text'], 20)}」，请合并为单条替换。"
                )
        cur_text = orig_text
        for item in reversed(para_edits):
            cur_text = cur_text[: item["start"]] + item["new_text"] + cur_text[item["end"] :]
            applied_count += 1
        if not cur_text.strip():
            raise ValueError(f"第 {p_num} 段替换后变为空段，已拒绝执行。")
        if cur_text != orig_text:
            sim = compute_text_similarity(orig_text, cur_text)
            max_change_ratio = max(max_change_ratio, max(0.0, 1.0 - sim))
            patches.append({"from": p_num, "to": p_num, "new_text": cur_text})
            touched_paragraphs.append(p_num)

    if not patches:
        return {
            "content": original_content,
            "touched_paragraphs": [],
            "edited_ranges": [],
            "applied_count": applied_count,
            "max_paragraph_change_ratio": 0.0,
            "relocations": relocations,
        }

    spliced = splice_paragraph_patches(original_content, patches)
    return {
        "content": spliced["content"],
        "touched_paragraphs": touched_paragraphs,
        "edited_ranges": spliced["patched_ranges"],
        "applied_count": applied_count,
        "max_paragraph_change_ratio": round(max_change_ratio, 4),
        "relocations": relocations,
    }


def detect_ai_original_revert(
    current_content: str,
    next_content: str,
    pre_engine_content: str | None,
    touched_paragraphs: list[int],
    min_span_chars: int = 14,
) -> dict[str, Any]:
    """Soft anti-revert warning (never hard-rejects) when pasting verbatim spans from pre-engine AI text."""
    if not pre_engine_content or not touched_paragraphs:
        return {"reverted_paragraphs": [], "warnings": []}
    orig_norm = re.sub(r"\s+", "", pre_engine_content)
    if len(orig_norm) < min_span_chars:
        return {"reverted_paragraphs": [], "warnings": []}

    cur_doc_norm = re.sub(r"\s+", "", current_content)
    next_blocks = parse_paragraphs(next_content)
    reverted: list[int] = []
    for p_num in touched_paragraphs:
        if p_num < 1 or p_num > len(next_blocks):
            continue
        next_norm = re.sub(r"\s+", "", next_blocks[p_num - 1]["text"])
        if len(next_norm) < min_span_chars:
            continue
        found = False
        for i in range(0, len(next_norm) - min_span_chars + 1, 2):
            span = next_norm[i : i + min_span_chars]
            if span in orig_norm and span not in cur_doc_norm:
                found = True
                break
        if found:
            reverted.append(p_num)

    if not reverted:
        return {"reverted_paragraphs": [], "warnings": []}
    para_list = "、".join(f"第{n}段" for n in reverted)
    para_spec = ",".join(str(n) for n in reverted)
    return {
        "reverted_paragraphs": reverted,
        "warnings": [
            f"软提醒：{para_list} 引入了与引擎改写前原稿连续一致的片段（可能带回高 AI 味）。若属于缺失整句事实/因果的大修，建议确认事实 100% 准确后，仅对这 {len(reverted)} 段运行 1 次 `patch --paras {para_spec} --lock-facts` 洗回全绿。"
        ],
    }


# ---------------------------------------------------------------------------
# 3. Span Alignment & Deterministic Routing Engine (Parity with packages/core)
# ---------------------------------------------------------------------------


def _align_span(
    body_len: int, leading_ws: int, blocks: list[dict[str, Any]], start_char: Any, end_char: Any
) -> dict[str, Any]:
    if (
        not isinstance(start_char, int)
        or not isinstance(end_char, int)
        or start_char < 0
        or end_char <= start_char
        or end_char > body_len
    ):
        return {"aligned": False, "paragraphs": [], "range": None}

    abs_start = leading_ws + start_char
    abs_end = leading_ws + end_char
    numbers = [b["number"] for b in blocks if b["end"] > abs_start and b["start"] < abs_end]
    if not numbers:
        return {"aligned": False, "paragraphs": [], "range": None}
    from_p, to_p = numbers[0], numbers[-1]
    return {
        "aligned": True,
        "paragraphs": numbers,
        "range": {"from": from_p} if from_p == to_p else {"from": from_p, "to": to_p},
    }


def align_scan_response(content: str, raw: dict[str, Any], cfg: dict[str, Any]) -> dict[str, Any]:
    """Align raw scan character offsets onto 1-based paragraph numbers."""
    normalized = content.replace("\r\n", "\n")
    body = normalized.strip()
    leading_ws = len(normalized) - len(normalized.lstrip())
    blocks = parse_paragraphs(normalized)
    body_len = len(body)
    cat_labels = cfg.get("category_labels", {})

    win_section = raw.get("window_265") or {}
    windows: list[dict[str, Any]] = []
    for item in win_section.get("windows") or []:
        mapped = _align_span(body_len, leading_ws, blocks, item.get("start_char"), item.get("end_char"))
        windows.append(
            {
                "index": item.get("index"),
                "chars": item.get("chars"),
                "ai_prob": item.get("ai_prob", 0.0),
                "start_char": item.get("start_char"),
                "end_char": item.get("end_char"),
                "aligned": mapped["aligned"],
                "paragraphs": mapped["paragraphs"],
                "range": mapped["range"],
                "preview": item.get("preview", ""),
            }
        )

    def _map_para(item: dict[str, Any]) -> dict[str, Any]:
        mapped = _align_span(body_len, leading_ws, blocks, item.get("start_char"), item.get("end_char"))
        cat = item.get("top_category", "none")
        return {
            "para_index": item.get("para_index"),
            "ai_prob": item.get("ai_prob", 0.0),
            "top_category": cat,
            "top_category_label": item.get("top_category_label") or cat_labels.get(cat, cat),
            "top_category_prob": item.get("top_category_prob"),
            "aligned": mapped["aligned"],
            "paragraphs": mapped["paragraphs"],
            "range": mapped["range"],
            "preview": item.get("preview", ""),
        }

    paragraphs = [_map_para(p) for p in (raw.get("paragraphs") or [])]

    defect_raw = raw.get("defect_summary")
    defect_summary = None
    if isinstance(defect_raw, dict):
        defect_summary = {
            "evaluated_paragraphs": defect_raw.get("evaluated_paragraphs", 0),
            "flagged_paragraphs": defect_raw.get("flagged_paragraphs", 0),
            "macro_bloat_paragraphs": defect_raw.get("macro_bloat_paragraphs", 0),
            "style_ai_paragraphs": defect_raw.get("style_ai_paragraphs", 0),
            "macro_bloat_ratio": defect_raw.get("macro_bloat_ratio", 0.0),
            "macro_bloat_share_of_flagged": defect_raw.get("macro_bloat_share_of_flagged", 0.0),
            "category_counts": defect_raw.get("category_counts") or {},
            "macro_bloat_spans": [_map_para(s) for s in (defect_raw.get("macro_bloat_spans") or [])],
        }

    summary = {
        "chars": raw.get("chars", body_len),
        "segment_ai_prob": raw.get("segment_ai_prob", 0.0),
        "segment_ai_max": raw.get("segment_ai_max"),
        "speaker_error_prob": raw.get("speaker_error_prob"),
        "sent_len_median": raw.get("sent_len_median"),
        "sent_len_std": raw.get("sent_len_std"),
        "window_count": win_section.get("count", len(windows)),
        "window_avg_ai_prob": win_section.get("avg_ai_prob"),
        "window_max_ai_prob": win_section.get("max_ai_prob"),
        "window_pass_rate_lt05": win_section.get("pass_rate_lt05"),
    }

    return {
        "total_paragraphs": len(blocks),
        "service_elapsed_sec": raw.get("elapsed_sec"),
        "summary": summary,
        "windows": windows,
        "paragraphs": paragraphs,
        "defect_summary": defect_summary,
    }


def extract_problem_spots(
    *,
    windows: list[dict[str, Any]],
    paragraphs: list[dict[str, Any]],
    defect_summary: dict[str, Any] | None,
    window_threshold: float,
) -> list[dict[str, Any]]:
    spots: list[dict[str, Any]] = []
    hot_windows = sorted(
        (w for w in windows if w["ai_prob"] >= window_threshold),
        key=lambda w: w["ai_prob"],
        reverse=True,
    )
    for w in hot_windows[:8]:
        spots.append(
            {
                "kind": "window",
                "window_index": w["index"],
                "range": w["range"],
                "ai_prob": w["ai_prob"],
                "label": f"265字高AI味窗 (>={window_threshold})",
                "preview": w.get("preview", ""),
            }
        )

    para_pool = paragraphs or (defect_summary.get("macro_bloat_spans", []) if defect_summary else [])
    para_cutoff = max(0.5, window_threshold)
    flagged_paras = sorted(
        (
            p
            for p in para_pool
            if p["ai_prob"] >= para_cutoff and p.get("top_category") and p["top_category"] != "none"
        ),
        key=lambda p: p["ai_prob"],
        reverse=True,
    )
    for p in flagged_paras[:10]:
        spots.append(
            {
                "kind": "paragraph",
                "para_index": p["para_index"],
                "range": p["range"],
                "ai_prob": p["ai_prob"],
                "category": p["top_category"],
                "label": p.get("top_category_label") or p["top_category"],
                "category_prob": p.get("top_category_prob"),
                "preview": p.get("preview", ""),
            }
        )
    return spots


def compute_routing(
    aligned: dict[str, Any], cfg: dict[str, Any], *, attempt: int = 0
) -> dict[str, Any]:
    """Compute deterministic routing recommendation respecting mode & target level."""
    target_level = cfg.get("target_level", "balanced")
    inkwash_mode = cfg.get("inkwash_mode", "engine-auto")
    max_llm_attempts = int(cfg.get("max_llm_attempts", 2))
    presets = cfg.get("target_levels", {})
    if target_level not in presets:
        raise ValueError(f"未知 target_level: {target_level}")
    if inkwash_mode not in INKWASH_MODE_LABELS:
        raise ValueError(f"未知 inkwash_mode: {inkwash_mode}")

    preset = dict(presets[target_level])
    if isinstance(cfg.get("thresholds"), dict):
        preset = _deep_merge(preset, cfg["thresholds"])

    skip_seg = float(preset["skip_threshold_segment"])
    skip_win_max = float(preset["skip_threshold_window_max"])
    target_pass_rate = float(preset["target_window_pass_rate"])
    best_of = int(preset.get("surgical_best_of", 4))

    summary = aligned["summary"]
    windows = aligned["windows"]
    paragraphs = aligned["paragraphs"]
    defect_summary = aligned.get("defect_summary")

    seg_prob = float(summary["segment_ai_prob"])
    win_max = max(
        [w["ai_prob"] for w in windows],
        default=summary["window_max_ai_prob"] if summary["window_max_ai_prob"] is not None else seg_prob,
    )
    hot_windows = [w for w in windows if w["ai_prob"] >= skip_win_max]
    pass_rate = (
        round((len(windows) - len(hot_windows)) / len(windows), 4)
        if windows
        else summary.get("window_pass_rate_lt05")
    )
    hot_para_ranges = merge_paragraph_numbers([p for w in hot_windows for p in w["paragraphs"]])
    problem_spots = extract_problem_spots(
        windows=windows,
        paragraphs=paragraphs,
        defect_summary=defect_summary,
        window_threshold=skip_win_max,
    )

    macro_bloat_paras = defect_summary.get("macro_bloat_paragraphs", 0) if defect_summary else 0
    evaluated_paras = defect_summary.get("evaluated_paragraphs", 0) if defect_summary else 0
    macro_bloat_ratio = float(defect_summary.get("macro_bloat_ratio", 0.0)) if defect_summary else 0.0
    macro_bloat_ranges = merge_paragraph_numbers(
        [p for item in (defect_summary.get("macro_bloat_spans", []) if defect_summary else []) for p in item["paragraphs"]]
    )

    policy_meta = {
        "target_level": target_level,
        "target_level_label": preset.get("label", target_level),
        "inkwash_mode": inkwash_mode,
        "inkwash_mode_label": INKWASH_MODE_LABELS[inkwash_mode],
        "max_llm_attempts": max_llm_attempts,
        "attempt": attempt,
        "thresholds": {
            "skip_threshold_segment": skip_seg,
            "skip_threshold_window_max": skip_win_max,
            "target_window_pass_rate": target_pass_rate,
        },
    }
    metrics = {
        "seg_prob": seg_prob,
        "win_max": win_max,
        "hot_window_count": len(hot_windows),
        "window_pass_rate_at_target": pass_rate,
        "macro_bloat_ratio": macro_bloat_ratio,
        "macro_bloat_paragraphs": macro_bloat_paras,
    }

    if target_level == "off":
        return {
            "route": "keep",
            "target_met": True,
            "policy": policy_meta,
            "problem_spots": problem_spots,
            "label": "自动去味已关闭（仅体检）",
            "reason": "当前仅开启问题诊断，不自动建议改写。",
            "next_step": "按需查阅问题点，由作者或调用方自主决定是否修改或切换目标档位。",
            "metrics": metrics,
        }

    if target_pass_rate >= 1.0:
        target_met = seg_prob < skip_seg and win_max < skip_win_max
    else:
        target_met = (
            seg_prob < skip_seg
            and (pass_rate is None or pass_rate >= target_pass_rate)
            and win_max < min(0.85, skip_win_max + 0.2)
        )

    if target_met:
        flagged_nums: list[int] = []
        for s in problem_spots:
            r = s.get("range")
            if r:
                flagged_nums.extend(range(r["from"], (r.get("to") or r["from"]) + 1))
        flagged_ranges = merge_paragraph_numbers(flagged_nums)
        flagged_text = format_paragraph_ranges(flagged_ranges)
        has_residual = len(problem_spots) > 0
        return {
            "route": "keep",
            "target_met": True,
            "policy": policy_meta,
            "problem_spots": problem_spots,
            **({"suggested_paragraphs": flagged_ranges} if flagged_ranges else {}),
            "label": f"整体达标 · 另有 {len(problem_spots)} 处局部可精修"
            if has_residual
            else f"已达标 · {policy_meta['target_level_label']}",
            "reason": (
                f"整段 AI 概率 {seg_prob} < {skip_seg}，265 字短窗最高 {win_max}"
                f"{'（过检率 ' + f'{pass_rate * 100:.1f}%' + '）' if pass_rate is not None else ''}，"
                f"整体满足「{policy_meta['target_level_label']}」标准"
                f"{f'；局部段落（{flagged_text}）仍有提示' if has_residual and flagged_text else ''}。"
            ),
            "next_step": (
                f"整体已达标，可直接定稿；若用户要求继续微调局部提示段（{flagged_text or '见 problem_spots'}），"
                "尊重用户意愿执行局部修改即可。"
                if has_residual
                else "整体已达标，可直接定稿；如用户仍指定特定段落希望润色，按要求执行局部修改即可。"
            ),
            "metrics": metrics,
        }

    if inkwash_mode == "llm-only" or (inkwash_mode == "llm-first" and attempt < max_llm_attempts):
        target_ranges = hot_para_ranges or macro_bloat_ranges
        range_text = format_paragraph_ranges(target_ranges)
        next_attempt = attempt + 1
        remaining = max(0, max_llm_attempts - attempt)
        is_only = inkwash_mode == "llm-only"
        return {
            "route": "llm_self_fix",
            "target_met": False,
            "policy": policy_meta,
            "problem_spots": problem_spots,
            "suggested_paragraphs": target_ranges,
            "next_attempt": next_attempt,
            **({} if is_only else {"remaining_llm_attempts": remaining}),
            "label": (
                f"仅对话助手按问题点自改（第 {next_attempt} 轮）"
                if is_only
                else f"优先对话助手按问题点自改（第 {next_attempt}/{max_llm_attempts} 轮）"
            ),
            "reason": (
                f"尚未达到「{policy_meta['target_level_label']}」目标"
                f"（整段 {seg_prob}，最高窗 {win_max}，超标窗 {len(hot_windows)} 个"
                f"{f'，集中于 {range_text}' if range_text else ''}）；按当前策略优先由大模型针对问题点自改。"
            ),
            "next_step": (
                f"请仅改写 {range_text or 'problem_spots 标出段落'}（不动绿段），随后执行 "
                f"`audit --orig <原文> --new <改后> --rescan --attempt {next_attempt}` 复检。"
                if is_only
                else f"请先改写 {range_text or 'problem_spots 标出段落'}（不动绿段）后运行 "
                f"`audit --orig <原文> --new <改后> --rescan --attempt {next_attempt}`；"
                f"若满 {max_llm_attempts} 轮仍未达标，将转去味引擎兜底。"
            ),
            "metrics": metrics,
        }

    fallback_prefix = (
        f"大模型自改已满 {max_llm_attempts} 轮仍未达「{policy_meta['target_level_label']}」，自动转去味引擎兜底："
        if inkwash_mode == "llm-first"
        else ""
    )
    surgical_max_segment = max(0.4, skip_seg + 0.15)
    severe_chapter_bloat = (
        evaluated_paras >= 4
        and macro_bloat_ratio >= 0.35
        and macro_bloat_paras >= 4
        and seg_prob >= skip_seg
    )

    if (
        seg_prob < surgical_max_segment
        and 1 <= len(hot_windows) <= 4
        and len(hot_para_ranges) > 0
        and not severe_chapter_bloat
    ):
        para_arg = ",".join(
            f"{r['from']}-{r['to']}" if r.get("to") and r["to"] != r["from"] else str(r["from"])
            for r in hot_para_ranges
        )
        return {
            "route": "surgical_only",
            "target_met": False,
            "policy": policy_meta,
            "problem_spots": problem_spots,
            "suggested_paragraphs": hot_para_ranges,
            "label": "兜底局部精修（无需整章重跑）" if fallback_prefix else "局部精修（无需整章重跑）",
            "reason": (
                f"{fallback_prefix}整段 AI 概率较低（{seg_prob}），仅在 {format_paragraph_ranges(hot_para_ranges)} "
                f"检测到 {len(hot_windows)} 个 >= {skip_win_max} 的孤立 265 字窗口。"
            ),
            "next_step": f"直接执行 `patch <chapter> --paras {para_arg} --out <out>` 定点精修（best_of={best_of}，绿段不动）。",
            "metrics": metrics,
        }

    has_high_macro_bloat = bool(
        defect_summary
        and evaluated_paras >= 4
        and macro_bloat_ratio >= 0.3
        and macro_bloat_paras >= 4
    )
    bloat_hint = ""
    if has_high_macro_bloat:
        range_text = format_paragraph_ranges(macro_bloat_ranges)
        bloat_hint = (
            f"（另检测到 {macro_bloat_paras}/{evaluated_paras} 段疑似结构注水"
            f"{f'，集中于 {range_text}' if range_text else ''}，如需大段删减也可按需先精简）"
        )

    res: dict[str, Any] = {
        "route": "engine_direct",
        "target_met": False,
        "policy": policy_meta,
        "problem_spots": problem_spots,
        "label": "兜底直通整章去味" if fallback_prefix else "直通整章去味",
        "reason": f"{fallback_prefix}整段 AI 概率 {seg_prob}、265 字短窗最高 {win_max}，直接由去味引擎执行整章重构与滑窗精修{bloat_hint}。",
        "next_step": "执行 `rewrite <chapter> --out <out>` 完成整章去味与保真门禁验收。",
        "metrics": metrics,
    }
    if has_high_macro_bloat and macro_bloat_ranges:
        res["macro_bloat_paragraphs"] = macro_bloat_ranges
    return res


# ---------------------------------------------------------------------------
# 4. Local Fidelity Radar & Effectiveness Gate (Parity with packages/core)
# ---------------------------------------------------------------------------

_QUOTE_STRIP_RE = re.compile(r"“[^“”\n]*”|‘[^‘’\n]*’|「[^「」\n]*」|『[^『』\n]*』|\"[^\"\n]*\"")
_BRACKET_STRIP_RE = re.compile(r"【[^】\n]*】|《[^》\n]*》|（[^）\n]*）|\([^)\n]*\)")
_COMPOUND_WO_RE = re.compile(
    r"(?:自我|忘我|无我|本我|超我|敌我|物我|大我|小我|故我|你我|我方|我国|我军|我校|我院|"
    r"我司|我部|我等|我辈|我朝|我宗|我派|我门|我族|我家|非我|唯我|舍我|顺我|逆我|"
    r"你死我活|你争我吵|你追我赶|你来我往|你一言我一语|你推我搡|你侬我侬|尔虞我诈|"
    r"我行我素|卿卿我我|时不我待|依然故我|不分彼此)"
)
_UNQUOTED_INNER_SPEECH_RE = re.compile(
    r"(?:(?:仿佛|好像|像是|似乎)(?:在|正)?(?:对[^：:，,\n]{0,8})?(?:告诉|提醒|警告|暗示|表明|说)[^：:，,\n]{0,8}[：:，,][^。！？!?\n]*(?:[。！？!?]|$)"
    r"|(?:(?:心里|心中|心底|暗自|暗暗|私下)(?:想道|心想|暗想|暗道|寻思|嘀咕|念叨|默念|盘算)|(?:心想|暗想|暗道|寻思))[：:，,]?[^。！？!?\n]{0,52}(?:[。！？!?]|$)"
    r"|意思(?:很明白|再明白不过|很清楚)[：:，,][^。！？!?\n]*(?:[。！？!?]|$))"
)
_NUMBER_TOKEN_RE = re.compile(
    r"(?:\d+(?:\.\d+)?(?:[%％万亿千百十年月日时分秒岁次步里尺丈寸斤两银钱铜文块元个名条只件章回节层阶品级重])?"
    r"|[零一二三四五六七八九十百千万两半]+(?:年|个月|月|天|日|夜|更|炷香|盏茶|刻钟|时辰|岁|里|丈|尺|寸|步|斤|两|贯|文|钱|成|分|倍|层|重|品|阶|级)"
    r"|(?:子|丑|寅|卯|辰|巳|午|未|申|酉|戌|亥)时|初[一二三四五六七八九十])"
)
_TRIVIAL_NUMS = {"十分", "一半", "一分", "两分", "三分", "一时", "一夜", "一天", "一年", "一两", "一重", "一成"}
_TIME_ANCHORS = [
    "清晨", "早上", "清早", "上午", "早饭", "早点",
    "中午", "正午", "午饭", "晌午",
    "下午", "午后",
    "傍晚", "黄昏", "日落",
    "天黑", "晚上", "夜里", "夜晚", "深夜", "半夜", "晚饭",
]
_COARSE_TERMS = ["扯淡", "卧槽", "我操", "他妈的", "妈的", "傻逼", "牛逼", "老子"]
_PAUSE_TIC_RE = re.compile(
    r"没有立刻|没有出声|静了一瞬|静了片刻|停了一下|顿了一下|低头看了看|没有追问|没有接话|只是看着"
)
_CONCRETE_CONTAINER_RE = re.compile(
    r"(?P<noun>衣柜|木柜|铁柜|药柜|柜子|柜|抽屉|桌面|桌子|木桌|石桌|书桌|案几|床底|床头|床铺|枕头|枕|箱子|木箱|皮箱|铁箱|"
    r"木盒|铁盒|锦盒|玉盒|纸盒|盒子|钱袋|布袋|麻袋|口袋|衣兜|帆布包|包裹|背包|书包|"
    r"药罐|陶罐|瓦罐|铁罐|小罐|罐子|酒坛|坛子|瓷瓶|玉瓶|药瓶|瓶子|碗架|书架|货架|木架|架子|"
    r"竹筐|背篓|药篓|铁锅|砂锅|灶台|水桶|木桶|脸盆|木盆|花盆|车厢|马车|船舱)"
    r"(?P<loc>里面|里头|当中|之内|上面|上头|之上|下面|底下|之下|外面|外头|之外|里|内|中|上|顶|下|底|外)"
    r"(?![去来])"
)


def _strip_for_narration(value: str) -> str:
    s = _QUOTE_STRIP_RE.sub(" ", value)
    s = _BRACKET_STRIP_RE.sub(" ", s)
    s = _UNQUOTED_INNER_SPEECH_RE.sub(" ", s)
    s = _COMPOUND_WO_RE.sub(" ", s)
    return s


def _excerpt_around(text: str, idx: int, before: int = 10, after: int = 14) -> str:
    start = max(0, idx - before)
    end = min(len(text), idx + after)
    core = re.sub(r"\s+", " ", text[start:end]).strip()
    prefix = "…" if start > 0 else ""
    suffix = "…" if end < len(text) else ""
    return f"{prefix}{core}{suffix}"


def _scan_paired_quote_kind(
    blocks: list[dict[str, Any]], open_ch: str, close_ch: str, label: str
) -> list[dict[str, Any]]:
    issues: list[dict[str, Any]] = []
    for idx, block in enumerate(blocks):
        text = block["text"]
        depth = 0
        open_pos = -1
        reported_in_para = False
        for pos, ch in enumerate(text):
            if ch == open_ch:
                if depth != 0:
                    issues.append(
                        {
                            "paragraph": block["number"],
                            "reason": f"{label}左引号嵌套未闭合",
                            "snippet": _excerpt_around(text, pos),
                        }
                    )
                    reported_in_para = True
                    open_pos = pos
                    depth = 1
                else:
                    depth = 1
                    open_pos = pos
            elif ch == close_ch:
                if depth != 1:
                    issues.append(
                        {
                            "paragraph": block["number"],
                            "reason": f"{label}右引号多余或出现在左引号前",
                            "snippet": _excerpt_around(text, pos),
                        }
                    )
                    reported_in_para = True
                    depth = 0
                    open_pos = -1
                else:
                    depth = 0
                    open_pos = -1
        if depth != 0 and not reported_in_para:
            next_block = blocks[idx + 1] if idx + 1 < len(blocks) else None
            valid_continuation = text.startswith(open_ch) and bool(
                next_block and next_block["text"].startswith(open_ch)
            )
            if not valid_continuation:
                issues.append(
                    {
                        "paragraph": block["number"],
                        "reason": f"{label}未闭合",
                        "snippet": _excerpt_around(
                            text, open_pos if open_pos >= 0 else max(0, len(text) - 12)
                        ),
                    }
                )
    return issues


def find_quote_pairing_issues(text: str, max_issues: int = 8) -> list[dict[str, Any]]:
    """Paragraph-aware quote pairing checker aligned with @inkwash/core & modal_deploy."""
    blocks = parse_paragraphs(text)
    if not blocks:
        return []
    all_issues: list[dict[str, Any]] = [
        *_scan_paired_quote_kind(blocks, "“", "”", "中文双引号"),
        *_scan_paired_quote_kind(blocks, "「", "」", "直角引号"),
    ]
    for block in blocks:
        straight = block["text"].count('"')
        if straight % 2 != 0:
            pos = block["text"].find('"')
            all_issues.append(
                {
                    "paragraph": block["number"],
                    "reason": f"英文直双引号数量为奇数({straight})",
                    "snippet": _excerpt_around(block["text"], pos if pos >= 0 else 0),
                }
            )
    all_issues.sort(key=lambda item: item["paragraph"])
    seen: set[tuple[int, str]] = set()
    deduped: list[dict[str, Any]] = []
    for item in all_issues:
        key = (item["paragraph"], item["reason"])
        if key in seen:
            continue
        seen.add(key)
        deduped.append(item)
        if len(deduped) >= max_issues:
            break
    return deduped


def _detect_quote_structure_break(orig: str, out: str) -> dict[str, Any] | None:
    out_issues = find_quote_pairing_issues(out, max_issues=16)
    if not out_issues:
        return None
    orig_issues = find_quote_pairing_issues(orig, max_issues=32)
    new_issues = out_issues
    if orig_issues:
        orig_snippets = {item["snippet"] for item in orig_issues}
        reason_budget = Counter(item["reason"] for item in orig_issues)
        filtered: list[dict[str, Any]] = []
        for item in out_issues:
            if item["snippet"] in orig_snippets:
                if reason_budget[item["reason"]] > 0:
                    reason_budget[item["reason"]] -= 1
                continue
            if reason_budget[item["reason"]] > 0:
                reason_budget[item["reason"]] -= 1
                continue
            filtered.append(item)
        new_issues = filtered
    if not new_issues:
        return None
    top = new_issues[:8]
    formatted = "；".join(
        f"[P{item['paragraph']}] {item['reason']}「{item['snippet']}」" for item in top
    )
    suffix = f"（共 {len(new_issues)} 处）" if len(new_issues) > len(top) else ""
    return {"reason": f"{formatted}{suffix}", "issues": top}


def _loc_pole(loc: str) -> str:
    if loc in {"里", "内", "中", "里面", "里头", "当中", "之内"}:
        return "IN"
    if loc in {"上", "顶", "上面", "上头", "之上"}:
        return "ON"
    if loc in {"下", "底", "下面", "底下", "之下"}:
        return "UNDER"
    if loc in {"外", "外面", "外头", "之外"}:
        return "OUT"
    return loc


def compute_text_similarity(a_raw: str, b_raw: str) -> float:
    a = re.sub(r"\s+", "", a_raw or "")
    b = re.sub(r"\s+", "", b_raw or "")
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0
    if len(a) < 2 or len(b) < 2:
        return 1.0 if a == b else 0.0
    counts = Counter(a[i : i + 2] for i in range(len(a) - 1))
    overlap = 0
    for i in range(len(b) - 1):
        bg = b[i : i + 2]
        if counts[bg] > 0:
            overlap += 1
            counts[bg] -= 1
    return round((2 * overlap) / (len(a) + len(b) - 2), 4)


def detect_degeneration(orig_raw: str, out_raw: str) -> dict[str, Any]:
    orig = (orig_raw or "").replace("\r\n", "\n").strip()
    out = (out_raw or "").replace("\r\n", "\n").strip()
    issues: list[dict[str, Any]] = []
    if not out:
        return {"severe": True, "issues": [{"code": "EMPTY_OUTPUT", "severe": True, "message": "改写输出为空"}]}

    in_c, out_c = len(orig), len(out)
    ratio = out_c / max(1, in_c)
    if in_c >= 80 and ratio < 0.45:
        issues.append(
            {
                "code": "LENGTH_COLLAPSE",
                "severe": True,
                "message": f"输出异常塌缩（{in_c}→{out_c}字，仅为原稿 {ratio * 100:.1f}%）",
            }
        )
    elif in_c >= 80 and ratio > 1.85:
        issues.append(
            {
                "code": "LENGTH_EXPLOSION",
                "severe": True,
                "message": f"输出异常膨胀（{in_c}→{out_c}字，为原稿 {ratio * 100:.1f}%）",
            }
        )

    m_rep = re.search(r"([^\s]{2,24})\1{5,}", out)
    if m_rep:
        issues.append(
            {
                "code": "REPETITION_LOOP",
                "severe": True,
                "message": f'检测到连续复读退化片段（"{m_rep.group(1)[:16]}" 连续重复多次）',
            }
        )
    elif re.search(r"(?:……[\s\n]*){8,}", out):
        issues.append({"code": "ELLIPSIS_LOOP", "severe": True, "message": "检测到连续省略号退化循环"})

    lines = [ln.strip() for ln in out.split("\n") if ln.strip()]
    if len(lines) >= 12:
        unique_ratio = len(set(lines)) / len(lines)
        if unique_ratio < 0.4:
            issues.append(
                {
                    "code": "LINE_CYCLE_LOOP",
                    "severe": True,
                    "message": f"检测到周期性复读行退化（共 {len(lines)} 行，唯一行仅占 {unique_ratio * 100:.1f}%）",
                }
            )

    heading_re = re.compile(r"^第\s*[0-9零一二三四五六七八九十百千万两]+\s*[章节回卷页]")
    if not heading_re.match(orig) and heading_re.match(out):
        issues.append(
            {
                "code": "HALLUCINATED_HEADING",
                "severe": True,
                "message": f'改写擅自编造了不存在的章节标题前缀（"{out.splitlines()[0][:24]}"）',
            }
        )

    return {"severe": any(i.get("severe") for i in issues), "issues": issues}


def compute_fidelity_diff(
    original_text: str, rewritten_text: str, known_entities: list[str] | None = None
) -> dict[str, Any]:
    """Deterministic post-rewrite fidelity radar aligned with @inkwash/core."""
    orig = (original_text or "").replace("\r\n", "\n")
    out = (rewritten_text or "").replace("\r\n", "\n")

    missing_entities = []
    dropped_entities = []
    seen: set[str] = set()
    for raw_name in known_entities or []:
        name = raw_name.strip()
        if len(name) < 2 or len(name) > 16 or name in seen:
            continue
        seen.add(name)
        before = orig.count(name)
        if before == 0:
            continue
        after = out.count(name)
        if after == 0:
            missing_entities.append({"name": name, "before": before, "after": 0})
        elif before >= 3 and after <= before // 2:
            dropped_entities.append({"name": name, "before": before, "after": after})

    orig_nums = Counter(t for t in _NUMBER_TOKEN_RE.findall(orig) if len(t) >= 2 and t not in _TRIVIAL_NUMS)
    out_nums = Counter(t for t in _NUMBER_TOKEN_RE.findall(out) if len(t) >= 2 and t not in _TRIVIAL_NUMS)
    missing_numbers = [
        {"token": tok, "before": cnt}
        for tok, cnt in orig_nums.items()
        if tok not in out_nums
    ]
    missing_numbers.sort(key=lambda x: (-x["before"], -len(x["token"])))

    orig_times = {t for t in _TIME_ANCHORS if t in orig}
    out_times = {t for t in _TIME_ANCHORS if t in out}
    dropped_t = sorted(orig_times - out_times)
    added_t = sorted(out_times - orig_times)
    time_shift = {"dropped": dropped_t[:6], "added": added_t[:6]} if dropped_t and added_t else None

    orig_narr = _strip_for_narration(orig)
    out_narr = _strip_for_narration(out)
    orig_first = orig_narr.count("我")
    out_first = out_narr.count("我")
    out_blocks = parse_paragraphs(out)

    pronoun_leak = None
    if orig_first == 0 and out_first > 0:
        snippets = []
        locations = []
        for b in out_blocks:
            b_narr = _strip_for_narration(b["text"])
            for m in re.finditer(r"我", b_narr):
                idx = m.start()
                snip = re.sub(r"\s+", " ", b_narr[max(0, idx - 12) : idx + 16]).strip()
                if snip:
                    snippets.append(snip)
                    locations.append({"paragraph": b["number"], "snippet": snip})
                if len(snippets) >= 4:
                    break
            if len(snippets) >= 4:
                break
        pronoun_leak = {"count": out_first, "snippets": snippets, "locations": locations}

    narr_chars = len(re.sub(r"\s+", "", orig_narr))
    min_fp_count = 2 if narr_chars <= 500 else max(4, math.ceil(narr_chars / 250))
    first_person_drop = (
        {"before": orig_first, "after": 0} if (orig_first >= min_fp_count and out_first == 0) else None
    )

    quote_break = _detect_quote_structure_break(orig, out)

    orig_q_cnt = len(re.findall(r"“[^”\n]{1,300}”|「[^」\n]{1,300}」", orig))
    out_q_cnt = len(re.findall(r"“[^”\n]{1,300}”|「[^」\n]{1,300}」", out))
    dialogue_shift = (
        {"before": orig_q_cnt, "after": out_q_cnt}
        if orig_q_cnt >= 4 and abs(out_q_cnt - orig_q_cnt) >= max(3, round(orig_q_cnt * 0.35))
        else None
    )

    injected_coarse = [t for t in _COARSE_TERMS if t not in orig and t in out]

    orig_p = _PAUSE_TIC_RE.findall(orig)
    out_p = _PAUSE_TIC_RE.findall(out)
    pause_tic_spike = (
        {"before": len(orig_p), "after": len(out_p), "terms": list(dict.fromkeys(out_p))[:6]}
        if len(out_p) >= 3 and len(out_p) >= len(orig_p) + 2
        else None
    )

    def _poles(txt: str) -> dict[str, set[str]]:
        res: dict[str, set[str]] = {}
        for m in _CONCRETE_CONTAINER_RE.finditer(txt):
            res.setdefault(m.group("noun"), set()).add(_loc_pole(m.group("loc")))
        return res

    orig_poles, out_poles = _poles(orig), _poles(out)
    locative_shift = []
    for noun, bset in orig_poles.items():
        aset = out_poles.get(noun)
        if aset and len(bset) == 1 and len(aset) == 1:
            bp, ap = next(iter(bset)), next(iter(aset))
            if bp != ap:
                locative_shift.append({"noun": noun, "before": bp, "after": ap})

    orig_lines = [l.strip() for l in orig.split("\n") if l.strip()]
    out_lines = [l.strip() for l in out.split("\n") if l.strip()]
    max_o = max((len(l) for l in orig_lines), default=0)
    max_n = max((len(l) for l in out_lines), default=0)
    max_oc = max((l.count("，") for l in orig_lines), default=0)
    max_nc = max((l.count("，") for l in out_lines), default=0)
    para_collapse = (
        {
            "orig_lines": len(orig_lines),
            "out_lines": len(out_lines),
            "max_orig_line": max_o,
            "max_out_line": max_n,
            "max_out_commas": max_nc,
        }
        if (
            (len(orig_lines) >= 8 and len(out_lines) <= max(2, len(orig_lines) // 3) and max_n >= 240 and max_o < 200)
            or (max_n >= 260 and max_o < 180 and max_n >= max_o * 1.9)
            or (max_nc >= 14 and max_oc <= 9)
        )
        else None
    )

    summary_lines: list[str] = []
    if quote_break:
        summary_lines.append(f"对白引号结构破损：{quote_break['reason']}")
    if first_person_drop:
        summary_lines.append(f"第一人称视角丢失：原稿旁白含「我」{first_person_drop['before']}处→0")
    if pronoun_leak:
        loc_sample = (
            "；".join(
                f"[P{loc['paragraph']}]「{loc['snippet']}」"
                for loc in (pronoun_leak.get("locations") or [])[:3]
            )
            or f"「{pronoun_leak['snippets'][0]}」"
        )
        summary_lines.append(f"第三人称旁白串入「我」({pronoun_leak['count']}处，如 {loc_sample})")
    if injected_coarse:
        summary_lines.append(f"文风窜入糙词[{','.join(injected_coarse)}]")
    if locative_shift:
        summary_lines.append(
            "空间方位翻转：" + "、".join(f"{x['noun']}({x['before']}→{x['after']})" for x in locative_shift[:6])
        )
    if pause_tic_spike:
        summary_lines.append(
            f"停顿口癖激增({pause_tic_spike['before']}→{pause_tic_spike['after']}处)：{'、'.join(pause_tic_spike['terms'])}"
        )
    if para_collapse:
        summary_lines.append(
            f"段落粘连糊墙：最长段 {para_collapse['max_orig_line']}→{para_collapse['max_out_line']} 字"
        )
    if time_shift:
        summary_lines.append(f"时段锚点变动：消失{time_shift['dropped']} / 新增{time_shift['added']}")
    if missing_entities:
        summary_lines.append("专名消失：" + "、".join(e["name"] for e in missing_entities[:8]))
    if missing_numbers:
        summary_lines.append("数字/时间词变动：" + "、".join(n["token"] for n in missing_numbers[:8]))
    if dialogue_shift:
        summary_lines.append(f"对白引号段数变化({dialogue_shift['before']}→{dialogue_shift['after']})")

    return {
        "missing_entities": missing_entities[:12],
        "dropped_entities": dropped_entities[:12],
        "missing_numbers": missing_numbers[:12],
        "time_shift": time_shift,
        "pronoun_leak": pronoun_leak,
        "first_person_drop": first_person_drop,
        "quote_structure_break": quote_break,
        "pause_tic_spike": pause_tic_spike,
        "locative_shift": locative_shift[:6],
        "injected_coarse": injected_coarse,
        "paragraph_collapse": para_collapse,
        "dialogue_shift": dialogue_shift,
        "summary_lines": summary_lines,
    }


def evaluate_rewrite_effectiveness(
    *,
    jev_before: dict[str, Any] | None = None,
    jev_after: dict[str, Any] | None = None,
    similarity: float | None = None,
    fidelity_diff: dict[str, Any] | None = None,
) -> dict[str, Any]:
    seg_before = jev_before.get("segment_ai_prob") if jev_before else None
    seg_after = jev_after.get("segment_ai_prob") if jev_after else None
    win_pass_before = (jev_before.get("window_265") or {}).get("pass_rate_lt05") if jev_before else None
    win_pass_after = (jev_after.get("window_265") or {}).get("pass_rate_lt05") if jev_after else None
    seg_drop = round(seg_before - seg_after, 4) if (seg_before is not None and seg_after is not None) else None
    win_gain = (
        round(win_pass_after - win_pass_before, 4)
        if (win_pass_before is not None and win_pass_after is not None)
        else None
    )

    reasons: list[str] = []
    q_break = bool(fidelity_diff and fidelity_diff.get("quote_structure_break"))
    fp_drop = bool(fidelity_diff and fidelity_diff.get("first_person_drop"))
    p_leak = bool(fidelity_diff and fidelity_diff.get("pronoun_leak") and fidelity_diff["pronoun_leak"]["count"] >= 1)
    coarse = bool(fidelity_diff and fidelity_diff.get("injected_coarse"))

    if q_break:
        reasons.append(f"对白引号破损({fidelity_diff['quote_structure_break']['reason']})")
    if fp_drop:
        reasons.append(f"疑似第一人称视角丢失(旁白「我」{fidelity_diff['first_person_drop']['before']}→0)")
    if p_leak:
        reasons.append(f"第三人称旁白串入「我」({fidelity_diff['pronoun_leak']['count']}处)")
    if coarse:
        reasons.append(f"文风窜入糙词[{','.join(fidelity_diff['injected_coarse'])}]")

    warning_suffix = f"【重点核查】{'；'.join(reasons)}（已正常落盘，请仅局部定点核修）。" if reasons else ""

    if seg_after is None:
        return {
            "effective": True,
            "grade": "improved_with_fidelity_warnings" if reasons else "unscored",
            "seg_before": seg_before,
            "seg_after": None,
            "seg_drop": None,
            "win_pass_before": win_pass_before,
            "win_pass_after": win_pass_after,
            "win_pass_gain": win_gain,
            "similarity": similarity,
            "reason": warning_suffix or "已完成本地保真核验（未复测 JEV）。",
        }

    seg_before_label = "N/A" if seg_before is None else str(seg_before)

    if seg_after < 0.25 and (win_pass_after is None or win_pass_after >= 0.8):
        return {
            "effective": True,
            "grade": "improved_with_fidelity_warnings" if reasons else "clean_pass",
            "seg_before": seg_before,
            "seg_after": seg_after,
            "seg_drop": seg_drop,
            "win_pass_before": win_pass_before,
            "win_pass_after": win_pass_after,
            "win_pass_gain": win_gain,
            "similarity": similarity,
            "reason": (
                f"AI 分已压低（{seg_before_label}→{seg_after}），{warning_suffix}"
                if reasons
                else f"去味达标（整段 {seg_before_label}→{seg_after}）。"
            ),
        }

    shallow_copy = (
        similarity is not None
        and similarity >= 0.86
        and seg_after >= 0.5
        and seg_before is not None
        and (seg_drop is None or seg_drop < 0.15)
    )
    no_drop = (
        seg_after >= 0.7
        and (seg_drop is None or seg_drop < 0.15)
        and (win_gain is None or win_gain < 0.15)
    )
    if shallow_copy or no_drop:
        return {
            "effective": False,
            "grade": "ineffective",
            "seg_before": seg_before,
            "seg_after": seg_after,
            "seg_drop": seg_drop,
            "win_pass_before": win_pass_before,
            "win_pass_after": win_pass_after,
            "win_pass_gain": win_gain,
            "similarity": similarity,
            "reason": f"去味效果不足（整段 {seg_before_label}→{seg_after}，相似度 {similarity}），建议改用结构删减或局部精修。",
        }

    return {
        "effective": True,
        "grade": "improved_with_fidelity_warnings" if reasons else "improved",
        "seg_before": seg_before,
        "seg_after": seg_after,
        "seg_drop": seg_drop,
        "win_pass_before": win_pass_before,
        "win_pass_after": win_pass_after,
        "win_pass_gain": win_gain,
        "similarity": similarity,
        "reason": (
            f"去味有明显改善（整段 {seg_before_label}→{seg_after}），{warning_suffix}"
            if reasons
            else f"去味有明显改善（整段 {seg_before_label}→{seg_after}）。"
        ),
    }


# ---------------------------------------------------------------------------
# 5. Dual HTTP Transport Client (Direct Service / Inkwash Gateway)
# ---------------------------------------------------------------------------


@contextmanager
def _service_lock(lock_file: Path | None) -> Iterator[None]:
    if lock_file is None:
        yield
        return
    lock_file.parent.mkdir(parents=True, exist_ok=True)
    with lock_file.open("a+", encoding="utf-8") as fh:
        fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(fh.fileno(), fcntl.LOCK_UN)


def _is_loopback_host(hostname: str | None) -> bool:
    if not hostname:
        return False
    clean = hostname.strip().lower()
    if clean == "localhost":
        return True
    try:
        return ipaddress.ip_address(clean).is_loopback
    except ValueError:
        return False


def validate_transport_url(raw_url: str, *, allow_insecure_http: bool = False) -> str:
    cleaned = (raw_url or "").strip().rstrip("/")
    parsed = urllib.parse.urlparse(cleaned)
    scheme = parsed.scheme.lower()
    if scheme not in ("https", "http") or not parsed.hostname:
        raise ValueError(f"不安全的服务端点 URL（仅支持 https:// 或回环 http://）: {raw_url}")
    if parsed.username or parsed.password:
        raise ValueError("服务端点 URL 不允许内嵌账号密码")
    if scheme == "http" and not _is_loopback_host(parsed.hostname) and not allow_insecure_http:
        raise ValueError(
            f"安全策略拦截非回环明文 HTTP 端点: {cleaned}（请改用 https://，或确属受信任内网时显式传 --allow-insecure-http / 设置 INKWASH_ALLOW_INSECURE_HTTP=1）"
        )
    return cleaned


class _SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Validates redirect targets and strips Authorization/Cookie across origins."""

    def __init__(self, *, allow_insecure_http: bool = False) -> None:
        super().__init__()
        self._allow_insecure_http = allow_insecure_http

    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: Any,
        code: int,
        msg: str,
        headers: Any,
        newurl: str,
    ) -> urllib.request.Request | None:
        resolved = urllib.parse.urljoin(req.full_url, newurl)
        validate_transport_url(resolved, allow_insecure_http=self._allow_insecure_http)
        redirected = super().redirect_request(req, fp, code, msg, headers, resolved)
        if redirected is not None and _normalize_origin(redirected.full_url) != _normalize_origin(
            req.full_url
        ):
            for hdr_map in (redirected.headers, redirected.unredirected_hdrs):
                for key in list(hdr_map.keys()):
                    if key.lower() in ("authorization", "cookie", "modal-key", "modal-secret"):
                        hdr_map.pop(key, None)
        return redirected


class InkwashTransport:
    """Version-agnostic HTTP client supporting both direct service and Inkwash gateway."""

    def __init__(self, cfg: dict[str, Any], secret_key: str) -> None:
        self.cfg = cfg
        self.secret_key = (secret_key or "").strip()
        self.transport = str(cfg.get("transport", "direct")).strip().lower()
        raw_base_url = str(cfg.get("base_url", "")).strip().rstrip("/")
        if self.transport not in ("direct", "gateway"):
            raise ValueError(f"不支持的 transport 类型: {self.transport}（仅支持 direct / gateway）")
        if not raw_base_url:
            raise ValueError(
                "未配置 Inkwash 服务端点 base_url。请在 ~/.config/inkwash/config.json "
                "或环境变量 INKWASH_BASE_URL 中设置。"
            )
        self.allow_insecure_http = bool(cfg.get("allow_insecure_http", False))
        self.base_url = validate_transport_url(
            raw_base_url, allow_insecure_http=self.allow_insecure_http
        )
        parsed_base = urllib.parse.urlparse(self.base_url)
        host_lower = (parsed_base.hostname or "").strip().lower().rstrip(".")
        self._is_modal_host = host_lower.endswith(".modal.run") or host_lower.endswith(".modal.direct")
        self.modal_proxy_key = str(cfg.get("modal_proxy_key") or "").strip()
        self.modal_proxy_secret = str(cfg.get("modal_proxy_secret") or "").strip()
        self.timeouts = cfg.get("timeouts_sec", {})
        self.lock_path = (
            Path(str(cfg.get("lock_file", DEFAULT_LOCK_FILE))).expanduser()
            if self.transport == "direct"
            else None
        )
        self.cookie_jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(self.cookie_jar),
            _SafeRedirectHandler(allow_insecure_http=self.allow_insecure_http),
        )

    def _request_json(
        self,
        method: str,
        path: str,
        *,
        body: dict[str, Any] | None = None,
        timeout_sec: float = 210.0,
        require_auth: bool = True,
        extra_headers: dict[str, str] | None = None,
        use_lock: bool = False,
        allow_404: bool = False,
    ) -> tuple[int, dict[str, Any]]:
        url = f"{self.base_url}{path}"
        headers = {
            "Accept": "application/json",
            "User-Agent": "inkwash-cli/1.0",
        }
        data_bytes: bytes | None = None
        if body is not None:
            data_bytes = json.dumps(body, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        if self.secret_key:
            headers["Authorization"] = f"Bearer {self.secret_key}"
        elif self.transport == "direct" and require_auth:
            raise RuntimeError(
                "direct 模式下未检测到 API Key；请在 config.json 配置 api_key_file 或设置 INKWASH_API_KEY。"
            )
        if (
            self.transport == "direct"
            and self._is_modal_host
            and self.modal_proxy_key
            and self.modal_proxy_secret
        ):
            headers["Modal-Key"] = self.modal_proxy_key
            headers["Modal-Secret"] = self.modal_proxy_secret
        model_id = str(self.cfg.get("model_id") or "").strip()
        if model_id:
            headers["X-Inkwash-Model"] = model_id
        if extra_headers:
            headers.update(extra_headers)

        req = urllib.request.Request(url, data=data_bytes, headers=headers, method=method)

        lock_ctx = _service_lock(self.lock_path if use_lock else None)
        with lock_ctx:
            try:
                with self.opener.open(req, timeout=timeout_sec) as resp:
                    raw = resp.read().decode("utf-8", errors="replace")
                    parsed = json.loads(raw) if raw.strip() else {}
                    return resp.status, parsed if isinstance(parsed, dict) else {"raw": parsed}
            except urllib.error.HTTPError as err:
                err_body = ""
                try:
                    err_body = err.read().decode("utf-8", errors="replace")[:800]
                except Exception:
                    pass
                safe_body = redact_secret(
                    redact_secret(err_body, self.secret_key), self.modal_proxy_secret
                )
                parsed_err: dict[str, Any] = {}
                try:
                    maybe = json.loads(err_body) if err_body.strip() else {}
                    if isinstance(maybe, dict):
                        parsed_err = maybe
                except Exception:
                    parsed_err = {}
                if err.code == 404 and allow_404:
                    return 404, parsed_err or {"error": safe_body}
                if err.code == 428 and self.transport == "gateway":
                    return 428, {"error": safe_body, "code": "ANONYMOUS_SESSION_REQUIRED"}
                if err.code == 503:
                    err_code = str(parsed_err.get("code") or "")
                    if err_code == "ENGINE_WARMING" or parsed_err.get("state") == "warming":
                        retry_ms = parsed_err.get("retryAfterMs")
                        if not isinstance(retry_ms, (int, float)):
                            ra_hdr = err.headers.get("Retry-After") if err.headers else None
                            retry_ms = int(float(ra_hdr) * 1000) if ra_hdr and ra_hdr.isdigit() else 3000
                        return 503, {
                            "code": "ENGINE_WARMING",
                            "state": "warming",
                            "retryAfterMs": int(retry_ms),
                            "error": redact_secret(
                                str(parsed_err.get("error") or safe_body), self.secret_key
                            ),
                        }
                    if err_code == "ENGINE_COOLDOWN" or parsed_err.get("state") == "cooldown_error":
                        retry_ms = parsed_err.get("retryAfterMs")
                        retry_hint = (
                            f"（约 {max(1, int(round(float(retry_ms) / 1000.0)))}s 后可重试）"
                            if isinstance(retry_ms, (int, float))
                            else ""
                        )
                        msg = redact_secret(
                            str(parsed_err.get("error") or "引擎健康检测失败，冷却退避中"),
                            self.secret_key,
                        )
                        raise RuntimeError(f"引擎冷却退避中{retry_hint}: {msg}") from None
                raise RuntimeError(f"HTTP {err.code} 调用 {path} 失败: {safe_body}") from None
            except urllib.error.URLError as err:
                safe_reason = redact_secret(str(err.reason), self.secret_key)
                raise RuntimeError(f"无法连接 Inkwash 服务 ({path}): {safe_reason}") from None

    def _probe_health(self, *, async_probe: bool = False) -> dict[str, Any]:
        timeout = float(self.timeouts.get("health", 210))
        qs = "?async=true" if async_probe else ""
        if self.transport == "gateway":
            _, data = self._request_json(
                "GET", f"/api/inkwash/health{qs}", timeout_sec=timeout, require_auth=False
            )
            return data
        status_code, data = self._request_json(
            "GET", f"/health{qs}", timeout_sec=timeout, require_auth=False, allow_404=True
        )
        if status_code == 404:
            status_code, data = self._request_json(
                "GET", f"/v1/health{qs}", timeout_sec=timeout, require_auth=True
            )
        if status_code == 503 and data.get("code") == "ENGINE_WARMING":
            return {
                "ok": True,
                "status": "initializing",
                "state": "warming",
                "retryAfterMs": data.get("retryAfterMs", 3000),
            }
        raw_status = str(data.get("status", "unknown"))
        is_ready = raw_status in ("ok", "ready") or data.get("state") == "warm"
        res: dict[str, Any] = {
            "ok": bool(data.get("ok")) or is_ready,
            "status": "ready" if is_ready else raw_status,
            "service": data.get("service")
            if isinstance(data.get("service"), dict)
            else {
                k: data.get(k)
                for k in ("version", "run_name", "rewriter", "detector", "gpu", "boot_sec")
                if data.get(k) is not None
            },
        }
        for k in ("state", "retryAfterMs", "warmExpiresAt", "cached"):
            if data.get(k) is not None:
                res[k] = data.get(k)
        return res

    def _wait_for_engine_ready(
        self, *, max_wait_sec: float, initial_retry_after_ms: int = 3000
    ) -> None:
        deadline = time.monotonic() + max(1.0, max_wait_sec)
        wait_ms = max(20, min(int(initial_retry_after_ms or 3000), 10000))
        print(
            f"[inkwash] 引擎冷却唤醒中，等待健康检测就绪（最长等待 {int(max_wait_sec)}s）...",
            file=sys.stderr,
        )
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise RuntimeError("等待引擎冷却唤醒超时，请稍后重试或运行 health 检查节点状态。")
            time.sleep(min(wait_ms / 1000.0, remaining))
            probe = self._probe_health(async_probe=True)
            state = str(probe.get("state") or "")
            status = str(probe.get("status") or "")
            if state == "warm" or status in ("ready", "ok"):
                return
            next_ms = probe.get("retryAfterMs")
            if isinstance(next_ms, (int, float)) and next_ms > 0:
                wait_ms = max(20, min(int(next_ms), 10000))

    def _request_with_warmup_retry(
        self,
        method: str,
        path: str,
        *,
        body: dict[str, Any] | None = None,
        timeout_sec: float = 210.0,
        require_auth: bool = True,
        use_lock: bool = False,
        max_warmup_retries: int = 2,
    ) -> tuple[int, dict[str, Any]]:
        max_wait = float(self.timeouts.get("health", 210))
        for attempt in range(max_warmup_retries + 1):
            status, resp = self._request_json(
                method,
                path,
                body=body,
                timeout_sec=timeout_sec,
                require_auth=require_auth,
                use_lock=use_lock,
            )
            if status == 503 and resp.get("code") == "ENGINE_WARMING":
                if attempt >= max_warmup_retries:
                    raise RuntimeError(
                        f"引擎仍在唤醒中，已达最大重试次数: {resp.get('error') or 'ENGINE_WARMING'}"
                    )
                self._wait_for_engine_ready(
                    max_wait_sec=max_wait,
                    initial_retry_after_ms=int(resp.get("retryAfterMs") or 3000),
                )
                continue
            return status, resp
        raise RuntimeError(f"调用 {path} 失败：超过最大唤醒重试次数")

    def health(self) -> dict[str, Any]:
        return self._probe_health(async_probe=False)

    def scan(self, text: str) -> dict[str, Any]:
        timeout = float(self.timeouts.get("scan", 210))
        sp = self.cfg.get("scan_params", {})
        payload = {
            "text": text,
            "include_windows": bool(sp.get("include_windows", True)),
            "include_paragraphs": bool(sp.get("include_paragraphs", True)),
            "window_chars": int(sp.get("window_chars", 265)),
            "top_k_paragraphs": int(sp.get("top_k_paragraphs", 12)),
            "temp": float(sp.get("temp", 0.9)),
        }
        if self.transport == "gateway":
            _, resp = self._request_with_warmup_retry(
                "POST", "/api/inkwash/scan", body=payload, timeout_sec=timeout, require_auth=False
            )
            return resp.get("data", resp)
        _, resp = self._request_with_warmup_retry(
            "POST", "/v1/jev/scan", body=payload, timeout_sec=timeout, use_lock=True
        )
        return resp

    def surgical_batch(self, items: list[dict[str, Any]], *, aggressive: bool = True) -> dict[str, Any]:
        timeout = float(self.timeouts.get("surgical", 240))
        level_cfg = self.cfg.get("target_levels", {}).get(self.cfg.get("target_level", "balanced"), {})
        rw_cfg = self.cfg.get("rewrite_params", {})
        payload = {
            "items": items,
            "temperature": float(level_cfg.get("surgical_temperature", 0.78)),
            "top_p": float(rw_cfg.get("top_p", 0.92)),
            "min_p": float(rw_cfg.get("min_p", 0.01)),
            "repetition_penalty": float(rw_cfg.get("repetition_penalty", 1.04)),
            "best_of": int(level_cfg.get("surgical_best_of", 4)),
            "aggressive": aggressive,
            "return_jev_scores": True,
        }
        if self.transport == "gateway":
            _, resp = self._request_with_warmup_retry(
                "POST",
                "/api/inkwash/surgical-batch",
                body=payload,
                timeout_sec=timeout,
                require_auth=False,
            )
            return resp.get("data", resp)
        _, resp = self._request_with_warmup_retry(
            "POST", "/v1/rewrite/surgical-batch", body=payload, timeout_sec=timeout, use_lock=True
        )
        return resp

    def rewrite(
        self,
        text: str,
        *,
        prev_context: str = "",
        locked_facts: list[str] | None = None,
        fidelity_mode: str | None = None,
        lora2_gate_mode: str | None = None,
    ) -> dict[str, Any]:
        timeout = float(self.timeouts.get("rewrite", 480))
        level_cfg = self.cfg.get("target_levels", {}).get(self.cfg.get("target_level", "balanced"), {})
        rw_cfg = self.cfg.get("rewrite_params", {})
        payload: dict[str, Any] = {
            "text": text,
            "prev_context": prev_context,
            "chunk_chars": int(rw_cfg.get("chunk_chars", 650)),
            "temperature": float(level_cfg.get("temperature", 0.78)),
            "top_p": float(rw_cfg.get("top_p", 0.92)),
            "min_p": float(rw_cfg.get("min_p", 0.01)),
            "repetition_penalty": float(rw_cfg.get("repetition_penalty", 1.04)),
            "pass1_best_of": int(rw_cfg.get("pass1_best_of", 3)),
            "pass2_mode": str(rw_cfg.get("pass2_mode", "sliding")),
            "surgical_second_pass": bool(rw_cfg.get("surgical_second_pass", True)),
            "surgical_sliding_window": bool(rw_cfg.get("surgical_sliding_window", True)),
            "surgical_threshold": float(level_cfg.get("surgical_threshold", 0.35)),
            "surgical_temperature": float(level_cfg.get("surgical_temperature", 0.78)),
            "surgical_max_rounds": int(level_cfg.get("surgical_max_rounds", 4)),
            "surgical_best_of": int(level_cfg.get("surgical_best_of", 4)),
            "surgical_max_blocks": int(rw_cfg.get("surgical_max_blocks", 16)),
            "max_elapsed_sec": int(rw_cfg.get("max_elapsed_sec", 300)),
            "coalesce_micro_paragraphs": bool(rw_cfg.get("coalesce_micro_paragraphs", False)),
            "return_jev_scores": True,
            "preserve_frontmatter": False,
        }
        eff_fidelity = fidelity_mode or rw_cfg.get("fidelity_mode")
        if eff_fidelity in ("preserve", "reconstruct"):
            payload["fidelity_mode"] = eff_fidelity
        eff_lora2_gate = lora2_gate_mode or rw_cfg.get("lora2_gate_mode")
        if eff_lora2_gate in ("audit_only", "soft", "hard"):
            payload["lora2_gate_mode"] = eff_lora2_gate
        if locked_facts:
            clean_facts = [s.strip() for s in locked_facts if isinstance(s, str) and 2 <= len(s.strip()) <= 16]
            if clean_facts:
                payload["locked_facts"] = clean_facts[:32]
        if self.transport == "gateway":
            status, job = self._request_with_warmup_retry(
                "POST", "/api/inkwash/jobs/rewrite", body=payload, timeout_sec=30.0, require_auth=False
            )
            if status == 428:
                # Gateway issued actor cookie on 428; retry once with cookie.
                _, job = self._request_with_warmup_retry(
                    "POST",
                    "/api/inkwash/jobs/rewrite",
                    body=payload,
                    timeout_sec=30.0,
                    require_auth=False,
                )
            job_id = job.get("jobId")
            if not job_id or not isinstance(job_id, str):
                raise RuntimeError(f"Gateway 未返回有效 jobId: {job}")
            safe_job_id = urllib.parse.quote(job_id.strip(), safe="")
            deadline = time.monotonic() + timeout
            while time.monotonic() < deadline:
                _, polled = self._request_json(
                    "GET", f"/api/inkwash/jobs/{safe_job_id}", timeout_sec=30.0, require_auth=False
                )
                st = polled.get("status")
                if st == "completed" and isinstance(polled.get("result"), dict):
                    return polled["result"]
                if st in ("failed", "cancelled"):
                    raise RuntimeError(f"Gateway 改写任务失败: {polled.get('error')}")
                time.sleep(2.0)
            raise RuntimeError("Gateway 整章改写轮询超时")

        _, resp = self._request_with_warmup_retry(
            "POST", "/v1/rewrite", body=payload, timeout_sec=timeout, use_lock=True
        )
        return resp


# ---------------------------------------------------------------------------
# 5.5 Zero-Cost Physical Fingerprints & Bad-Draft Classification (2.4 Parity)
# ---------------------------------------------------------------------------

_PM_TEMP_TOUCH_RE = re.compile(r"(?:冰凉|微凉|温热|炙热|滚烫|寒意|凉意|暖意|潮湿|湿冷|干燥|发凉|发烫|刺骨|冰冷)")
_PM_LIGHT_SCENE_RE = re.compile(
    r"(?:阳光|月光|灯光|光影|阴影|余晖|暮色|夜色|晨雾|薄雾|雾气|风声|微风|冷风|空气中|空气里|空气仿佛|光线|昏黄|惨白|斑驳|洒在|笼罩|映出|拉长)"
)
_PM_MICRO_BODY_RE = re.compile(
    r"(?:目光|眼神|眉头|嘴角|指尖|喉结|呼吸|心跳|瞳孔|眼底|眼眸|眉心|唇角|下颌|胸口|脊背|太阳穴|肩头)"
)
_PM_SMELL_RE = re.compile(
    r"(?:味道|气息|气味|弥漫|扑鼻|飘着|带着一股|闻起来|闻到|铁锈味|血腥味|霉味|焦香|腥味|清香|余味|烟味|呛人|刺鼻)"
)
_PM_SPATIAL_CAMERA_RE = re.compile(r"(?:贴着|扫过|顺着|隔着|在半空|半空中|落在|停在)")
_PM_JIANG_TRANS_RE = re.compile(r"将[^，。！？\n“”]{1,16}(?:了|着|过|住|掉|出|起|进|下|上|去|回|来|成|至|向|入|在)")
_PM_NOT_BUT_RE = re.compile(r"(?:不是|并非|不再|没有)[^。！？\n]{2,22}[，,]\s*(?:而是|却|只是|反而)")
_PM_PAUSE_BEAT_RE = re.compile(r"(?:顿了顿|顿了一下|停顿了|沉默了|静了一瞬|没有立刻|没有马上|没有接话|沉默不语)")
_PM_COLLOQ_QUOTE_RE = re.compile(
    r"(?:嘛|呗|啊|呀|呢|吧|咧|咋|啥|咱|甭|嘿|哼|切|喂|哎|哟|滚|屁|扯|行了|得了|拉倒|算了|别介|哪儿|这儿|玩意|劲儿)"
)
_PM_CJK_RE = re.compile(r"[\u4e00-\u9fff]")
_PM_QUOTE_RE = re.compile(r"“([^”]*)”|「([^」]*)」")
_PM_RESTRAINED_CUES_RE = re.compile(
    r"(?:陛下|殿下|大人|宗门|道友|掌柜|东家|洋行|巡捕|公署|战舰|轨道|阵列|灵气|真气|剑意|衙门|朝堂|长老|师尊|旧街|栈房)"
)
_PM_LIGHT_CUES_RE = re.compile(
    r"(?:系统|面板|属性|叮咚|分期贷|外卖|社畜|打工|吐槽|离谱|好家伙|卧槽|氪金|签到|攻略|副本|魔导|弹幕)"
)


def _pm_mean(vals: list[int | float]) -> float:
    return (sum(vals) / len(vals)) if vals else 0.0


def _pm_median(vals: list[int | float]) -> float:
    if not vals:
        return 0.0
    s = sorted(vals)
    mid = len(s) // 2
    return float(s[mid]) if len(s) % 2 == 1 else (s[mid - 1] + s[mid]) / 2.0


def _pm_pstdev(vals: list[int | float]) -> float:
    if len(vals) <= 1:
        return 0.0
    avg = _pm_mean(vals)
    return math.sqrt(sum((v - avg) ** 2 for v in vals) / len(vals))


def compute_physical_profile(text: str) -> dict[str, Any]:
    """Compute zero-cost physical rhythm, sensory-camera, translationese, and dialogue metrics."""
    raw = (text or "").strip()
    n_chars = max(1, len(raw))
    paras = [p.strip() for p in re.split(r"\n+", raw) if p.strip()]
    sents = [s.strip() for s in re.split(r"[。！？!?]+", raw) if len(s.strip()) >= 2]
    slens = [len(s) for s in sents] or [0]
    plens = [len(p) for p in paras] or [0]

    cjk_n = max(1, len(_PM_CJK_RE.findall(raw)))
    sent_mean = _pm_mean(slens)
    sent_std = _pm_pstdev(slens)
    comma_per_sent = raw.count("，") / max(1, len(sents))
    para_med = _pm_median(plens)
    short_para_ratio = sum(1 for x in plens if x <= 28) / max(1, len(plens))

    temp_n = len(_PM_TEMP_TOUCH_RE.findall(raw))
    light_n = len(_PM_LIGHT_SCENE_RE.findall(raw))
    body_n = len(_PM_MICRO_BODY_RE.findall(raw))
    smell_n = len(_PM_SMELL_RE.findall(raw))
    cam_n = len(_PM_SPATIAL_CAMERA_RE.findall(raw))
    sensory_tot = temp_n + light_n + body_n + smell_n + cam_n

    de_pct = raw.count("的") / cjk_n * 100.0
    jiang_n = len(_PM_JIANG_TRANS_RE.findall(raw))
    not_but_n = len(_PM_NOT_BUT_RE.findall(raw))
    pause_n = len(_PM_PAUSE_BEAT_RE.findall(raw))

    quotes: list[str] = []
    pingpong_runs = 0
    run = 0
    for p in paras:
        qs = [m.group(1) if m.group(1) is not None else (m.group(2) or "") for m in _PM_QUOTE_RE.finditer(p)]
        if qs:
            if len(p) <= 45:
                run += 1
                if run == 4:
                    pingpong_runs += 1
            else:
                run = 0
            for q in qs:
                if len(q) >= 4:
                    quotes.append(q)
        else:
            run = 0

    q_chars = sum(len(q) for q in quotes)
    qlens = [len(q) for q in quotes] or [0]
    q_colloq = sum(len(_PM_COLLOQ_QUOTE_RE.findall(q)) for q in quotes)
    scale_10k = 10000.0 / n_chars

    return {
        "chars": len(raw),
        "paras": len(paras),
        "sent_mean": round(sent_mean, 2),
        "sent_std": round(sent_std, 2),
        "comma_per_sent": round(comma_per_sent, 3),
        "para_med": round(para_med, 1),
        "short_para_ratio": round(short_para_ratio, 4),
        "de_pct": round(de_pct, 3),
        "jiang_1k": round(jiang_n / n_chars * 1000.0, 3),
        "jiang_count": jiang_n,
        "not_but_10k": round(not_but_n * scale_10k, 2),
        "temp_touch_10k": round(temp_n * scale_10k, 2),
        "light_scene_10k": round(light_n * scale_10k, 2),
        "micro_body_10k": round(body_n * scale_10k, 2),
        "smell_10k": round(smell_n * scale_10k, 2),
        "spatial_camera_10k": round(cam_n * scale_10k, 2),
        "sensory_camera_10k": round(sensory_tot * scale_10k, 2),
        "pause_beat_10k": round(pause_n * scale_10k, 2),
        "quote_count": len(quotes),
        "quote_len_mean": round(_pm_mean(qlens), 2) if quotes else 0.0,
        "quote_len_std": round(_pm_pstdev(qlens), 2) if len(quotes) > 1 else 0.0,
        "pingpong_runs_10k": round(pingpong_runs * scale_10k, 2),
        "quote_colloq_10k": round(q_colloq / q_chars * 10000.0, 1) if q_chars > 0 else 0.0,
    }


def detect_coarse_register(text: str) -> dict[str, Any]:
    """Detect 3-tier coarse register guardrail: restrained | everyday | light."""
    raw = (text or "").strip()
    n = max(1, len(raw))
    restrained_score = len(_PM_RESTRAINED_CUES_RE.findall(raw)) / n * 1000.0
    light_score = len(_PM_LIGHT_CUES_RE.findall(raw)) / n * 1000.0

    if restrained_score >= 1.2 and restrained_score > light_score * 1.4:
        return {
            "register": "restrained",
            "label": "克制 / 严肃 / 古风民国",
            "max_quote_colloq_10k": 110,
            "guidance": "保持克制与年代/设定质感，压低油滑口语助词（嘛/呗/拉倒/玩意儿），避免洗成现代相声腔。",
        }
    if light_score >= 0.9 and light_score >= restrained_score:
        return {
            "register": "light",
            "label": "轻快 / 爽文 / 吐槽",
            "max_quote_colloq_10k": 185,
            "guidance": "保持干脆利落与鲜活声口，允许自然口语与短促反问，但避免过度油滑和刻意玩梗。",
        }
    return {
        "register": "everyday",
        "label": "现代日常 / 都市叙事",
        "max_quote_colloq_10k": 150,
        "guidance": "自然平实、呼吸错落，口语贴合角色身份，去书面公文腔与翻译腔。",
    }


def classify_draft_condition(
    text: str,
    scan_summary: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Classify bad AI bloat drafts and flag JEV false-green risk using physical fingerprints."""
    profile = compute_physical_profile(text)
    coarse_register = detect_coarse_register(text)
    signals: list[str] = []
    severity = 0

    if profile["sensory_camera_10k"] >= 55:
        signals.append(f"五感/镜头介词打卡偏高 ({profile['sensory_camera_10k']}/万字)")
        severity += 2 if profile["sensory_camera_10k"] >= 80 else 1
    if profile["de_pct"] >= 4.0:
        signals.append(f"“的”字修饰密度偏高 ({profile['de_pct']:.2f}%)")
        severity += 1
    if profile["jiang_1k"] >= 1.2:
        signals.append(f"书面“将字句”翻译腔偏多 ({profile['jiang_1k']}/千字)")
        severity += 1
    if profile["pingpong_runs_10k"] >= 5.5:
        signals.append(f"连续碎乒乓对白密集 ({profile['pingpong_runs_10k']}/万字)")
        severity += 1
    if profile["chars"] >= 400 and profile["sent_std"] <= 13.5 and profile["comma_per_sent"] <= 1.55:
        signals.append(f"句长节拍器电报体 (std={profile['sent_std']}, 逗号/句={profile['comma_per_sent']})")
        severity += 1
    if profile["pause_beat_10k"] >= 3.0:
        signals.append(f"微停顿报幕口癖偏多 ({profile['pause_beat_10k']}/万字)")
        severity += 1

    is_heavy = severity >= 2
    seg_ai = scan_summary.get("segment_ai_prob") if isinstance(scan_summary, dict) else None
    win_max = scan_summary.get("window_max_ai_prob") if isinstance(scan_summary, dict) else None
    false_green_risk = (
        is_heavy
        and isinstance(seg_ai, (int, float))
        and seg_ai < 0.25
        and (win_max is None or (isinstance(win_max, (int, float)) and win_max < 0.35))
    )

    return {
        "condition": "heavy_ai_bloat" if is_heavy else "clean_or_light",
        "recommended_fidelity_mode": "reconstruct" if is_heavy else "preserve",
        "recommended_workflow": "surgical_director_then_engine" if is_heavy else "engine_direct",
        "coarse_register": coarse_register,
        "profile": profile,
        "signals": signals,
        "false_green_risk": false_green_risk,
    }


# ---------------------------------------------------------------------------
# 6. CLI Commands & Output Formatting
# ---------------------------------------------------------------------------


def _read_input_text(file_arg: str) -> str:
    if file_arg == "-":
        return sys.stdin.read()
    path = Path(file_arg).expanduser()
    if not path.is_file():
        raise FileNotFoundError(f"输入文件不存在: {path}")
    return path.read_text(encoding="utf-8")


def _emit_output(payload: dict[str, Any], summary_lines: list[str], *, as_json: bool, secret: str) -> None:
    if as_json:
        raw = json.dumps(payload, ensure_ascii=False, indent=2)
        print(redact_secret(raw, secret))
    else:
        print(redact_secret("\n".join(summary_lines), secret))


def _format_scan_summary(
    aligned: dict[str, Any],
    routing: dict[str, Any],
    draft_diagnosis: dict[str, Any] | None = None,
) -> list[str]:
    s = aligned["summary"]
    pol = routing["policy"]
    pass_rate = s.get("window_pass_rate_lt05")
    pass_rate_str = f"{pass_rate * 100:.1f}%" if pass_rate is not None else "N/A"
    win_max_str = s["window_max_ai_prob"] if s["window_max_ai_prob"] is not None else "N/A"
    seg_max_str = s["segment_ai_max"] if s["segment_ai_max"] is not None else "N/A"
    lines = [
        f"【单章体检】字数：{s['chars']}｜段数：{aligned['total_paragraphs']}｜档位：{pol['target_level']}｜模式：{pol['inkwash_mode']}（第 {pol['attempt']}/{pol['max_llm_attempts']} 轮）",
        f"- 整段 AI 概率：{s['segment_ai_prob']:.4f}（最高段 {seg_max_str}）",
        f"- 265 字短窗：最高 {win_max_str}｜过检率(<0.5) {pass_rate_str}｜超标窗 {routing['metrics']['hot_window_count']}/{s['window_count']}",
    ]
    ds = aligned.get("defect_summary")
    if ds:
        lines.append(
            f"- 病灶分布：已评 {ds['evaluated_paragraphs']} 段，告警 {ds['flagged_paragraphs']} 段（结构注水 {ds['macro_bloat_paragraphs']} 段 / {ds['macro_bloat_ratio']*100:.1f}%）"
        )
    if draft_diagnosis:
        reg = draft_diagnosis["coarse_register"]
        prof = draft_diagnosis["profile"]
        cond_label = "重度 AI 注水/坏稿（建议先外科手术减法 + --fidelity-mode reconstruct）" if draft_diagnosis["condition"] == "heavy_ai_bloat" else "轻中度可直洗（默认 --fidelity-mode preserve）"
        lines.append(
            f"- 物理指纹：{cond_label}｜语域 `{reg['register']}`（{reg['label']}）｜五感镜头 {prof['sensory_camera_10k']}/万字｜的 {prof['de_pct']:.2f}%｜将 {prof['jiang_1k']}/千字｜句长std {prof['sent_std']}｜乒乓 {prof['pingpong_runs_10k']}/万字"
        )
        if draft_diagnosis["signals"]:
            lines.append("- 物理告警：" + "；".join(draft_diagnosis["signals"]))
        if draft_diagnosis["false_green_risk"]:
            lines.append("- ⚠️ 漏绿风险：JEV 分数偏低但物理指纹明显 AI 化，建议勿直接放行，按硬事实账本执行外科手术改稿后再送洗味。")
    lines.append(
        f"- 路由建议：{'✅ 已达标' if routing['target_met'] else '❌ 未达标'} | `{routing['route']}`（{routing['label']}）"
    )
    lines.append(f"- 下一步：{routing['next_step']}")
    if routing["problem_spots"]:
        lines.append("【问题定位 problem_spots】")
        for sp in routing["problem_spots"][:10]:
            loc = format_paragraph_ranges([sp["range"]]) if sp.get("range") else (
                f"窗#{sp['window_index']}" if sp["kind"] == "window" else f"段#{sp['para_index']}"
            )
            if sp["kind"] == "window":
                lines.append(f"  · [{loc}] ai={sp['ai_prob']:.3f}：「{sp['preview']}」")
            else:
                lines.append(f"  · [{loc}] {sp['label']}({sp['category']}, ai={sp['ai_prob']:.3f})：「{sp['preview']}」")
    return lines


def cmd_config(args: argparse.Namespace, cfg: dict[str, Any], meta: dict[str, Any]) -> int:
    safe_cfg = {
        k: v for k, v in cfg.items() if k not in ("api_key", "modal_proxy_key", "modal_proxy_secret")
    }
    if "api_key" in cfg and cfg["api_key"]:
        safe_cfg["api_key"] = "[REDACTED]"
    if cfg.get("modal_proxy_key"):
        safe_cfg["modal_proxy_key"] = "[REDACTED]"
    if cfg.get("modal_proxy_secret"):
        safe_cfg["modal_proxy_secret"] = "[REDACTED]"
    payload = {
        "effective_config": safe_cfg,
        "auth": {
            "configured": meta["api_key_configured"],
            "source": redact_secret(meta["api_key_source"], meta["_api_key_secret"]),
        },
        "config_sources": meta["sources"],
    }
    lines = [
        f"transport: {safe_cfg.get('transport')} | base_url: {safe_cfg.get('base_url') or '(未配置)'}",
        f"inkwash_mode: {safe_cfg.get('inkwash_mode')} | target_level: {safe_cfg.get('target_level')} | max_llm_attempts: {safe_cfg.get('max_llm_attempts')}",
        f"single_chapter_max_chars: {safe_cfg.get('single_chapter_max_chars')} | auth_configured: {meta['api_key_configured']} ({meta['api_key_source']})",
        "layers: " + " -> ".join(f"{s['layer']}({s['path']})" for s in meta["sources"]),
    ]
    _emit_output(payload, lines, as_json=args.json, secret=meta["_api_key_secret"])
    return 0


def cmd_health(args: argparse.Namespace, cfg: dict[str, Any], meta: dict[str, Any]) -> int:
    client = InkwashTransport(cfg, meta["_api_key_secret"])
    res = client.health()
    svc = res.get("service") or {}
    lines = [
        f"service ok: {res.get('ok')} | status: {res.get('status')}",
        f"version: {svc.get('version', 'unknown')} | run_name: {svc.get('run_name') or svc.get('runName') or 'unknown'}",
        f"rewriter: {svc.get('rewriter', 'unknown')} | detector: {svc.get('detector', 'unknown')}",
    ]
    _emit_output(res, lines, as_json=args.json, secret=meta["_api_key_secret"])
    return 0 if res.get("ok") else 2


def cmd_scan(args: argparse.Namespace, cfg: dict[str, Any], meta: dict[str, Any]) -> int:
    text = _read_input_text(args.file)
    validate_single_chapter(
        text,
        max_chars=int(cfg.get("single_chapter_max_chars", 15000)),
        hard_api_max_chars=int(cfg.get("hard_api_max_chars", 30000)),
        allow_long=args.allow_long,
        force_single=args.force_single,
    )
    body = text.replace("\r\n", "\n").strip()
    client = InkwashTransport(cfg, meta["_api_key_secret"])
    raw = client.scan(body)
    aligned = align_scan_response(text, raw, cfg)
    routing = compute_routing(aligned, cfg, attempt=args.attempt)
    draft_diagnosis = classify_draft_condition(body, scan_summary=aligned["summary"])
    payload = {"aligned": aligned, "routing": routing, "draft_diagnosis": draft_diagnosis}
    _emit_output(
        payload,
        _format_scan_summary(aligned, routing, draft_diagnosis),
        as_json=args.json,
        secret=meta["_api_key_secret"],
    )
    return 0


def cmd_patch(args: argparse.Namespace, cfg: dict[str, Any], meta: dict[str, Any]) -> int:
    if cfg.get("inkwash_mode") == "llm-only" and not args.force_engine:
        raise RuntimeError("当前为 llm-only 模式，禁止调用去味引擎 patch；如需单次覆盖可传 --mode engine-auto 或 --force-engine。")
    text = _read_input_text(args.file)
    validate_single_chapter(
        text,
        max_chars=int(cfg.get("single_chapter_max_chars", 15000)),
        hard_api_max_chars=int(cfg.get("hard_api_max_chars", 30000)),
        allow_long=args.allow_long,
        force_single=args.force_single,
    )
    blocks = parse_paragraphs(text)
    ranges = parse_para_spec(args.paras, len(blocks))
    if len(ranges) > 12:
        raise ValueError("单次 patch 最多支持 12 个段落区间。")

    ref_blocks: list[dict[str, Any]] | None = None
    ref_full_text: str | None = None
    if getattr(args, "source_ref", None):
        ref_full_text = _read_input_text(args.source_ref)
        ref_blocks = parse_paragraphs(ref_full_text)
    repair_notes_val = (getattr(args, "repair_notes", None) or "").strip()[:800]
    lock_facts = bool(getattr(args, "lock_facts", False))

    items: list[dict[str, Any]] = []
    for r in ranges:
        seg_text = "\n\n".join(blocks[i - 1]["text"] for i in range(r["from"], r["to"] + 1))
        prev_start = max(1, r["from"] - 2)
        prev_ctx = "\n\n".join(blocks[i - 1]["text"] for i in range(prev_start, r["from"]))[-300:]
        next_end = min(len(blocks), r["to"] + 2)
        next_ctx = "\n\n".join(blocks[i - 1]["text"] for i in range(r["to"] + 1, next_end + 1))[:300]
        item: dict[str, Any] = {"text": seg_text, "prev_context": prev_ctx}
        if next_ctx:
            item["next_context"] = next_ctx
        src_ref: str | None = None
        if ref_blocks is not None and r["to"] <= len(ref_blocks):
            src_ref = "\n\n".join(ref_blocks[i - 1]["text"] for i in range(r["from"], r["to"] + 1))[:4000]
        elif ref_full_text is not None and len(ranges) == 1:
            src_ref = ref_full_text.strip()[:4000]
        elif lock_facts:
            src_ref = seg_text[:4000]
        if src_ref:
            item["source_reference"] = src_ref
        if repair_notes_val:
            item["repair_notes"] = repair_notes_val
        items.append(item)

    client = InkwashTransport(cfg, meta["_api_key_secret"])
    batch_res = client.surgical_batch(items, aggressive=not args.mild)
    results = batch_res.get("results")
    if not isinstance(results, list) or not results:
        raise RuntimeError("局部精修未返回有效结果列表")

    has_explicit_index = any(isinstance(item, dict) and "index" in item for item in results)
    by_index: dict[int, dict[str, Any]] = {}
    if has_explicit_index:
        for item in results:
            if not isinstance(item, dict):
                continue
            idx = item.get("index")
            if isinstance(idx, bool) or not isinstance(idx, int) or idx < 0 or idx >= len(ranges):
                continue
            if idx not in by_index:
                by_index[idx] = item
    else:
        if len(results) != len(ranges):
            raise RuntimeError(f"局部精修返回条数不匹配: 期望 {len(ranges)}，实际 {len(results)}")
        for idx, item in enumerate(results):
            if isinstance(item, dict):
                by_index[idx] = item

    patches = []
    for idx, r in enumerate(ranges):
        matched = by_index.get(idx)
        if not matched:
            continue
        rw_text = matched.get("rewritten_text")
        if isinstance(rw_text, str) and rw_text.strip():
            patches.append({"from": r["from"], "to": r["to"], "new_text": rw_text.strip()})
    if not patches:
        raise RuntimeError("局部精修未返回任何有效改写文本")

    spliced = splice_paragraph_patches(text, patches)
    new_text = spliced["content"]
    entities = [e.strip() for e in (args.entities or "").split(",") if e.strip()]
    degen = detect_degeneration(text, new_text)
    fidelity = compute_fidelity_diff(text, new_text, entities)
    similarity = compute_text_similarity(text, new_text)
    effectiveness = evaluate_rewrite_effectiveness(similarity=similarity, fidelity_diff=fidelity)

    blocked = (degen["severe"] or not effectiveness["effective"]) and not args.no_guard
    if blocked:
        payload = {
            "accepted": False,
            "blocked_reason": degen["issues"][0]["message"] if degen["severe"] else effectiveness["reason"],
            "degeneration": degen,
            "fidelity_diff": fidelity,
            "effectiveness": effectiveness,
        }
        lines = [f"❌ 局部精修结果被门禁拦截（未写入）：{payload['blocked_reason']}"]
        if fidelity["summary_lines"]:
            lines.append("保真雷达：" + "；".join(fidelity["summary_lines"]))
        _emit_output(payload, lines, as_json=args.json, secret=meta["_api_key_secret"])
        return 3

    if args.out:
        out_path = Path(args.out).expanduser()
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(new_text, encoding="utf-8")

    payload = {
        "accepted": True,
        "patched_ranges": spliced["patched_ranges"],
        "similarity": similarity,
        "degeneration": degen,
        "fidelity_diff": fidelity,
        "effectiveness": effectiveness,
        "out_file": str(args.out) if args.out else None,
        "rewritten_text": None if args.out and not args.json else new_text,
    }
    lines = [
        f"✅ 局部精修完成（{format_paragraph_ranges(spliced['patched_ranges'])}，其余绿段逐字未动，相似度 {similarity:.4f}）",
        *(["保真提醒：" + "；".join(fidelity["summary_lines"])] if fidelity["summary_lines"] else ["保真雷达：未发现异常。"]),
        *(
            [f"已写入：{args.out}"]
            if args.out
            else ["--- 改后正文 ---", new_text]
        ),
    ]
    _emit_output(payload, lines, as_json=args.json, secret=meta["_api_key_secret"])
    return 0


def cmd_replace_snippets(args: argparse.Namespace, cfg: dict[str, Any], meta: dict[str, Any]) -> int:
    text = _read_input_text(args.file)
    raw_spec = args.edits.strip()
    if raw_spec.startswith("@"):
        spec_path = Path(raw_spec[1:]).expanduser()
        raw_spec = spec_path.read_text(encoding="utf-8")
    parsed_edits = json.loads(raw_spec)
    if isinstance(parsed_edits, dict) and isinstance(parsed_edits.get("edits"), list):
        edits = parsed_edits["edits"]
    elif isinstance(parsed_edits, list):
        edits = parsed_edits
    else:
        raise ValueError("--edits 必须为 JSON 数组或包含 edits 列表的 JSON 对象（也支持 @文件路径）。")

    applied = apply_snippet_edits(text, edits)
    new_text = applied["content"]
    entities = [e.strip() for e in (args.entities or "").split(",") if e.strip()]
    fidelity = compute_fidelity_diff(text, new_text, entities)
    pre_engine_text = _read_input_text(args.orig) if args.orig else None
    revert_check = detect_ai_original_revert(
        text,
        new_text,
        pre_engine_text,
        applied["touched_paragraphs"],
    )

    if args.out:
        out_path = Path(args.out).expanduser()
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(new_text, encoding="utf-8")

    payload = {
        "accepted": True,
        "applied_count": applied["applied_count"],
        "touched_paragraphs": applied["touched_paragraphs"],
        "edited_ranges": applied["edited_ranges"],
        "relocations": applied.get("relocations", []),
        "max_paragraph_change_ratio": applied["max_paragraph_change_ratio"],
        "fidelity_diff": fidelity,
        "ai_revert_warning": revert_check,
        "out_file": str(args.out) if args.out else None,
        "content": None if args.out and not args.json else new_text,
    }
    range_desc = (
        format_paragraph_ranges(applied["edited_ranges"])
        if applied["edited_ranges"]
        else "无实质变动"
    )
    reloc_desc = (
        "；跨段自动对齐："
        + "、".join(f"原指P{r['from']}→实际P{r['to']}" for r in applied.get("relocations", []))
        if applied.get("relocations")
        else ""
    )
    lines = [
        f"✅ 局部精准替换完成（共 {applied['applied_count']} 处，涉及 {range_desc}{reloc_desc}，其余字符与段落字节级未动）",
        *(["保真提醒：" + "；".join(fidelity["summary_lines"])] if fidelity["summary_lines"] else ["保真雷达：未发现异常。"]),
        *(["⚠️ " + "；".join(revert_check["warnings"])] if revert_check["warnings"] else []),
        *(
            [f"已写入：{args.out}"]
            if args.out
            else ["--- 改后正文 ---", new_text]
        ),
    ]
    _emit_output(payload, lines, as_json=args.json, secret=meta["_api_key_secret"])
    return 0


def cmd_rewrite(args: argparse.Namespace, cfg: dict[str, Any], meta: dict[str, Any]) -> int:
    if cfg.get("inkwash_mode") == "llm-only" and not args.force_engine:
        raise RuntimeError("当前为 llm-only 模式，禁止调用去味引擎 rewrite；如需单次覆盖可传 --mode engine-auto 或 --force-engine。")
    text = _read_input_text(args.file)
    validate_single_chapter(
        text,
        max_chars=int(cfg.get("single_chapter_max_chars", 15000)),
        hard_api_max_chars=int(cfg.get("hard_api_max_chars", 30000)),
        allow_long=args.allow_long,
        force_single=args.force_single,
    )
    body = text.replace("\r\n", "\n").strip()
    prev_ctx = ""
    if args.prev_context:
        prev_ctx = _read_input_text(args.prev_context)[-300:]

    entities = [e.strip() for e in (args.entities or "").split(",") if e.strip()]
    client = InkwashTransport(cfg, meta["_api_key_secret"])
    rw = client.rewrite(
        body,
        prev_context=prev_ctx,
        locked_facts=entities,
        fidelity_mode=getattr(args, "fidelity_mode", None),
        lora2_gate_mode=getattr(args, "lora2_gate_mode", None),
    )
    new_text = str(rw.get("rewritten_text", "")).strip()

    degen = detect_degeneration(body, new_text)
    fidelity = compute_fidelity_diff(body, new_text, entities)
    fidelity_audit = rw.get("fidelity_audit")
    if isinstance(fidelity_audit, dict) and isinstance(fidelity_audit.get("issues"), list):
        fab_items = [i for i in fidelity_audit["issues"] if i.get("label") == "fabricated_or_flipped"]
        alt_items = [i for i in fidelity_audit["issues"] if i.get("label") == "dropped_or_altered"]
        if fab_items:
            desc = "、".join(
                f"[P{i['paragraph']}]「{str(i.get('sentence', ''))[:32]}」"
                if i.get("paragraph")
                else f"「{str(i.get('sentence', ''))[:32]}」"
                for i in fab_items[:5]
            )
            fidelity["summary_lines"].insert(0, f"LoRA-2语义反转/杜撰预警（{len(fab_items)}处）：{desc}")
        if alt_items:
            desc = "、".join(
                f"[P{i['paragraph']}]「{str(i.get('sentence', ''))[:28]}」"
                if i.get("paragraph")
                else f"「{str(i.get('sentence', ''))[:28]}」"
                for i in alt_items[:4]
            )
            fidelity["summary_lines"].append(f"LoRA-2细节改动/遗漏提示（{len(alt_items)}处）：{desc}")
    similarity = rw.get("char_similarity")
    if similarity is None:
        similarity = compute_text_similarity(body, new_text)
    effectiveness = evaluate_rewrite_effectiveness(
        jev_before=rw.get("jev_before"),
        jev_after=rw.get("jev_after"),
        similarity=float(similarity),
        fidelity_diff=fidelity,
    )

    blocked = (degen["severe"] or not effectiveness["effective"]) and not args.no_guard
    if blocked:
        payload = {
            "accepted": False,
            "blocked_reason": degen["issues"][0]["message"] if degen["severe"] else effectiveness["reason"],
            "degeneration": degen,
            "fidelity_diff": fidelity,
            "fidelity_audit": fidelity_audit,
            "effectiveness": effectiveness,
            "jev_before": rw.get("jev_before"),
            "jev_after": rw.get("jev_after"),
        }
        lines = [f"❌ 整章去味被门禁拦截（未写入）：{payload['blocked_reason']}"]
        if fidelity["summary_lines"]:
            lines.append("保真雷达：" + "；".join(fidelity["summary_lines"]))
        _emit_output(payload, lines, as_json=args.json, secret=meta["_api_key_secret"])
        return 3

    if args.out:
        out_path = Path(args.out).expanduser()
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(new_text, encoding="utf-8")

    payload = {
        "accepted": True,
        "similarity": similarity,
        "degeneration": degen,
        "fidelity_diff": fidelity,
        "fidelity_audit": fidelity_audit,
        "effectiveness": effectiveness,
        "jev_before": rw.get("jev_before"),
        "jev_after": rw.get("jev_after"),
        "out_file": str(args.out) if args.out else None,
        "rewritten_text": None if args.out and not args.json else new_text,
    }
    lines = [
        f"✅ 整章去味完成：{effectiveness['reason']}（相似度 {float(similarity):.4f}，{len(body)}→{len(new_text)}字）",
        *(["保真提醒：" + "；".join(fidelity["summary_lines"])] if fidelity["summary_lines"] else ["保真雷达：未发现异常。"]),
        *([f"已写入：{args.out}"] if args.out else ["--- 改后正文 ---", new_text]),
    ]
    _emit_output(payload, lines, as_json=args.json, secret=meta["_api_key_secret"])
    return 0


def cmd_audit(args: argparse.Namespace, cfg: dict[str, Any], meta: dict[str, Any]) -> int:
    orig = _read_input_text(args.orig)
    new = _read_input_text(args.new)
    validate_single_chapter(
        new,
        max_chars=int(cfg.get("single_chapter_max_chars", 15000)),
        hard_api_max_chars=int(cfg.get("hard_api_max_chars", 30000)),
        allow_long=args.allow_long,
        force_single=args.force_single,
    )
    entities = [e.strip() for e in (args.entities or "").split(",") if e.strip()]
    degen = detect_degeneration(orig, new)
    fidelity = compute_fidelity_diff(orig, new, entities)
    similarity = compute_text_similarity(orig, new)
    phys_before = compute_physical_profile(orig)
    phys_after = compute_physical_profile(new)

    aligned = None
    routing = None
    jev_after = None
    draft_diagnosis = None
    if args.rescan:
        client = InkwashTransport(cfg, meta["_api_key_secret"])
        jev_after = client.scan(new.replace("\r\n", "\n").strip())
        aligned = align_scan_response(new, jev_after, cfg)
        routing = compute_routing(aligned, cfg, attempt=args.attempt)
        draft_diagnosis = classify_draft_condition(new, scan_summary=aligned["summary"])

    effectiveness = evaluate_rewrite_effectiveness(
        jev_after=jev_after,
        similarity=similarity,
        fidelity_diff=fidelity,
    )
    passed = not degen["severe"] and effectiveness["effective"]
    payload = {
        "passed": passed,
        "similarity": similarity,
        "degeneration": degen,
        "fidelity_diff": fidelity,
        "physical_metrics": {"before": phys_before, "after": phys_after},
        "effectiveness": effectiveness,
        **({"aligned": aligned, "routing": routing, "draft_diagnosis": draft_diagnosis} if aligned else {}),
    }
    lines = [
        f"【保真与退化审计】结果：{'✅ 通过' if passed else '❌ 存在拦截级硬伤'}｜相似度 {similarity:.4f}｜评级 {effectiveness['grade']}",
        f"- 结论：{effectiveness['reason']}",
        f"- 物理指标变化：五感镜头 {phys_before['sensory_camera_10k']}→{phys_after['sensory_camera_10k']}/万字｜的 {phys_before['de_pct']:.2f}%→{phys_after['de_pct']:.2f}%｜将 {phys_before['jiang_count']}→{phys_after['jiang_count']}处｜句长std {phys_before['sent_std']}→{phys_after['sent_std']}｜乒乓 {phys_before['pingpong_runs_10k']}→{phys_after['pingpong_runs_10k']}",
        *(["- 退化问题：" + "；".join(i["message"] for i in degen["issues"])] if degen["issues"] else []),
        *(["- 保真雷达：" + "；".join(fidelity["summary_lines"])] if fidelity["summary_lines"] else ["- 保真雷达：无硬伤异常。"]),
    ]
    if aligned and routing:
        lines.append("")
        lines.extend(_format_scan_summary(aligned, routing, draft_diagnosis))
    _emit_output(payload, lines, as_json=args.json, secret=meta["_api_key_secret"])
    return 0 if passed else 3


def build_parser() -> argparse.ArgumentParser:
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--config", default=None, help="全局 JSON 配置文件路径（覆盖 ~/.config/inkwash/config.json）")
    common.add_argument("--transport", choices=["direct", "gateway"], default=None, help="传输通道：direct 或 gateway")
    common.add_argument("--url", default=None, help="服务端点 URL（覆盖配置）")
    common.add_argument("--mode", choices=["llm-first", "engine-auto", "llm-only"], default=None, help="去味决策模式")
    common.add_argument("--target", choices=["all-green", "balanced", "relaxed", "off"], default=None, help="达标档位")
    common.add_argument("--attempt", type=int, default=0, help="当前大模型自改复检轮次")
    common.add_argument("--max-chars", type=int, default=None, help="单章字数上限覆盖")
    common.add_argument("--allow-long", action="store_true", help="允许单章放宽至接口硬上限 30000 字")
    common.add_argument("--force-single", action="store_true", help="忽略多章节标题拦截（确属单章时使用）")
    common.add_argument(
        "--allow-insecure-http",
        action="store_true",
        default=None,
        help="允许连接非回环的受信任明文 HTTP 端点",
    )
    common.add_argument("--json", action="store_true", help="输出结构化 JSON")

    parser = argparse.ArgumentParser(
        prog="inkwash_cli.py",
        description="单章小说去 AI 味诊断、精修与保真审计 CLI（配置驱动 / 版本无关）",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_cfg = sub.add_parser("config", parents=[common], help="查看当前生效配置与鉴权状态（自动脱敏）")
    p_cfg.set_defaults(func=cmd_config)

    p_health = sub.add_parser("health", parents=[common], help="探测服务端可用性与当前在线模型版本")
    p_health.set_defaults(func=cmd_health)

    p_scan = sub.add_parser("scan", parents=[common], help="扫描单章 AI 味并给出段落问题点与路由建议")
    p_scan.add_argument("file", help="单章文本文件路径，或 '-' 从标准输入读取")
    p_scan.set_defaults(func=cmd_scan)

    p_patch = sub.add_parser("patch", parents=[common], help="仅对指定段号调用局部精修并拼回原文")
    p_patch.add_argument("file", help="单章文本文件路径，或 '-' 从标准输入读取")
    p_patch.add_argument("--paras", required=True, help="1-based 段落号或区间，如 '3,7-9,12'")
    p_patch.add_argument("--out", default=None, help="输出文件路径")
    p_patch.add_argument("--entities", default="", help="关键人物/专名清单（逗号分隔）")
    p_patch.add_argument(
        "--source-ref",
        default=None,
        help="可选：事实 100%% 正确的保真参考文本文件（按对应段号提取为 source_reference 透传给后端锁死保真）",
    )
    p_patch.add_argument(
        "--lock-facts",
        action="store_true",
        help="自动将输入文件对应段本身作为 source_reference 透传（适用于助手刚把 1-3 段事实修对后的定点洗味）",
    )
    p_patch.add_argument(
        "--repair-notes",
        default=None,
        help="可选：附加保真纠偏提示（<=800 字，仅强化防丢，不可替代先修对输入段落事实）",
    )
    p_patch.add_argument("--mild", action="store_true", help="关闭强打散 aggressive")
    p_patch.add_argument("--force-engine", action="store_true", help="无视 llm-only 限制强制调引擎")
    p_patch.add_argument("--no-guard", action="store_true", help="不因本地保真拦截而中止输出")
    p_patch.set_defaults(func=cmd_patch)

    p_snip = sub.add_parser(
        "replace-snippets",
        parents=[common],
        help="在指定段内做精确子串替换（不设死字数限制，其余字符字节级不动）",
    )
    p_snip.add_argument("file", help="单章文本文件路径，或 '-' 从标准输入读取")
    p_snip.add_argument(
        "--edits",
        required=True,
        help='JSON 数组或 @文件路径，每项含 {"paragraph": N, "oldText": "...", "newText": "..."}',
    )
    p_snip.add_argument("--out", default=None, help="输出文件路径")
    p_snip.add_argument(
        "--orig",
        default=None,
        help="可选：引擎改写前的原稿路径，用于输出大段回贴高 AI 味原稿时的软提醒（不拦截）",
    )
    p_snip.add_argument("--entities", default="", help="关键人物/专名清单（逗号分隔）")
    p_snip.set_defaults(func=cmd_replace_snippets)

    p_rw = sub.add_parser("rewrite", parents=[common], help="调用整章去味引擎改写单章并验收")
    p_rw.add_argument("file", help="单章文本文件路径，或 '-' 从标准输入读取")
    p_rw.add_argument("--out", default=None, help="输出文件路径")
    p_rw.add_argument("--prev-context", default=None, help="前一章末尾衔接文本文件（可选）")
    p_rw.add_argument("--entities", default="", help="关键人物/专名清单（逗号分隔）")
    p_rw.add_argument(
        "--fidelity-mode",
        choices=["preserve", "reconstruct"],
        default=None,
        help="保真模式：preserve（默认精细保真）或 reconstruct（重度注水/重构模式，仅锁硬锚点与核心段）",
    )
    p_rw.add_argument(
        "--lora2-gate-mode",
        choices=["audit_only", "soft", "hard"],
        default=None,
        help="LoRA-2 门禁模式：soft（默认，p_fab>=0.80 高置信杜撰软过滤）、audit_only（仅终审提示）或 hard（强门禁）",
    )
    p_rw.add_argument("--force-engine", action="store_true", help="无视 llm-only 限制强制调引擎")
    p_rw.add_argument("--no-guard", action="store_true", help="不因本地保真拦截而中止输出")
    p_rw.set_defaults(func=cmd_rewrite)

    p_audit = sub.add_parser("audit", parents=[common], help="对照原稿执行零依赖本地保真核验（支持 --rescan 一键复测）")
    p_audit.add_argument("--orig", required=True, help="原始单章文件")
    p_audit.add_argument("--new", required=True, help="改写后单章文件（或 '-' 从标准输入读取）")
    p_audit.add_argument("--entities", default="", help="关键人物/专名清单（逗号分隔）")
    p_audit.add_argument("--rescan", action="store_true", help="同时调用远端检测复测 JEV 分数与下一轮路由")
    p_audit.set_defaults(func=cmd_audit)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    cli_overrides = {
        "transport": args.transport,
        "base_url": args.url,
        "inkwash_mode": args.mode,
        "target_level": args.target,
        "single_chapter_max_chars": args.max_chars,
        "allow_insecure_http": True if args.allow_insecure_http else None,
    }
    try:
        cfg, meta = resolve_config(config_path=args.config, cli_overrides=cli_overrides)
        return int(args.func(args, cfg, meta))
    except Exception as exc:
        secret = ""
        try:
            _, m = resolve_config(config_path=args.config, cli_overrides=cli_overrides)
            secret = m.get("_api_key_secret", "")
        except Exception:
            pass
        msg = redact_secret(str(exc), secret)
        if getattr(args, "json", False):
            print(json.dumps({"error": msg}, ensure_ascii=False))
        else:
            print(f"[ERROR] {msg}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
