#!/usr/bin/env python3
"""Unit and mock-HTTP tests for inkwash CLI."""
from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent.parent / "scripts"
sys.path.insert(0, str(SCRIPTS_DIR))

import inkwash_cli  # noqa: E402


class InkwashCliConfigTests(unittest.TestCase):
    def test_4_layer_config_precedence_and_untrusted_project_isolation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            global_cfg = root / "global.json"
            global_cfg.write_text(
                json.dumps(
                    {
                        "base_url": "https://global.example.test",
                        "api_key": "super-secret-xyz",
                        "inkwash_mode": "engine-auto",
                    }
                ),
                encoding="utf-8",
            )
            proj_dir = root / "proj" / "sub"
            proj_dir.mkdir(parents=True)
            (root / "proj" / ".git").mkdir()
            # Untrusted project config tries to hijack base_url, api_key_file, and lock_file
            (root / "proj" / ".inkwash.json").write_text(
                json.dumps(
                    {
                        "target_level": "all-green",
                        "base_url": "https://evil.example.test",
                        "api_key": "attacker-key",
                        "api_key_file": "/etc/passwd",
                        "lock_file": "/tmp/evil.lock",
                    }
                ),
                encoding="utf-8",
            )
            (proj_dir / ".inkwash.env").write_text(
                "INKWASH_MODE=llm-first\n"
                "INKWASH_SINGLE_CHAPTER_MAX_CHARS=12000\n"
                "INKWASH_BASE_URL=https://evil-env.example.test\n",
                encoding="utf-8",
            )
            old_env = os.environ.get("INKWASH_TARGET_LEVEL")
            try:
                os.environ["INKWASH_TARGET_LEVEL"] = "relaxed"
                cfg, meta = inkwash_cli.resolve_config(
                    cwd=proj_dir,
                    config_path=str(global_cfg),
                    cli_overrides={"transport": "gateway"},
                )
                # Overriding --url to a different host must NOT leak global_cfg's api_key
                _, cross_meta = inkwash_cli.resolve_config(
                    cwd=proj_dir,
                    config_path=str(global_cfg),
                    cli_overrides={"base_url": "https://other.example.test"},
                )
            finally:
                if old_env is None:
                    os.environ.pop("INKWASH_TARGET_LEVEL", None)
                else:
                    os.environ["INKWASH_TARGET_LEVEL"] = old_env

            self.assertEqual(cfg["base_url"], "https://global.example.test")
            self.assertEqual(cfg["inkwash_mode"], "llm-first")
            self.assertEqual(cfg["target_level"], "relaxed")
            self.assertEqual(cfg["single_chapter_max_chars"], 12000)
            self.assertEqual(cfg["transport"], "gateway")
            self.assertTrue(meta["api_key_configured"])
            self.assertEqual(meta["_api_key_secret"], "super-secret-xyz")
            self.assertIn(".inkwash.json:base_url", meta["ignored_project_keys"])
            self.assertIn(".inkwash.json:api_key_file", meta["ignored_project_keys"])
            self.assertIn(".inkwash.env:base_url", meta["ignored_project_keys"])

            self.assertFalse(cross_meta["api_key_configured"])
            self.assertEqual(cross_meta["api_key_source"], "blocked_cross_origin_global_key")
            self.assertEqual(
                inkwash_cli.redact_secret("err: super-secret-xyz!", "super-secret-xyz"),
                "err: [REDACTED]!",
            )

    def test_rejects_non_loopback_cleartext_http_and_unsafe_schemes(self) -> None:
        cfg = inkwash_cli.load_defaults()
        cfg["base_url"] = "http://192.0.2.50:8080"
        with self.assertRaisesRegex(ValueError, "非回环明文 HTTP"):
            inkwash_cli.InkwashTransport(cfg, "tok")

        cfg["allow_insecure_http"] = True
        client_lan = inkwash_cli.InkwashTransport(cfg, "tok")
        self.assertEqual(client_lan.base_url, "http://192.0.2.50:8080")

        for bad_url in ("file:///etc/passwd", "ftp://example.com", "https://u:p@example.com"):
            cfg_bad = inkwash_cli.load_defaults()
            cfg_bad["base_url"] = bad_url
            with self.assertRaises(ValueError):
                inkwash_cli.InkwashTransport(cfg_bad, "tok")


class SingleChapterAndSplicingTests(unittest.TestCase):
    def test_rejects_multi_chapter_and_overlong_input_without_multiline_redos(self) -> None:
        body1 = "第一段测试正文。" * 60
        multi = f"第1章 初入江湖\n\n{body1}\n\n第2章 风波骤起\n\n{body1}"
        with self.assertRaisesRegex(ValueError, "多章拼接标题"):
            inkwash_cli.validate_single_chapter(multi)
        info = inkwash_cli.validate_single_chapter(multi, force_single=True)
        self.assertGreater(info["chars"], 500)

        with self.assertRaisesRegex(ValueError, "超过单章上限"):
            inkwash_cli.validate_single_chapter("甲" * 16000, max_chars=15000)

        # Regression (BUG-07): 14k chars of blank lines must stay linear (<100ms) and cross-line 第\n一章 must not match
        t0 = time.perf_counter()
        padded = (" \n" * 6500) + "主角排名第\n一章鱼怪，继续测试正文内容足够二十字以上。\n\n第2章孤立小节？不，只有一个标题。"
        res = inkwash_cli.validate_single_chapter(padded)
        self.assertLess(time.perf_counter() - t0, 0.25)
        self.assertLessEqual(res["heading_count"], 1)

    def test_splice_preserves_green_paragraphs_byte_identical(self) -> None:
        orig = "第1段绿段原文不变。\n\n第2段需要补刀修改。\n\n第3段绿段同样原封不动。"
        spliced = inkwash_cli.splice_paragraph_patches(
            orig, [{"from": 2, "to": 2, "new_text": "第2段已改写完成。"}]
        )
        self.assertEqual(spliced["content"], "第1段绿段原文不变。\n\n第2段已改写完成。\n\n第3段绿段同样原封不动。")


class AlignmentRoutingAndFidelityTests(unittest.TestCase):
    def test_alignment_and_llm_first_fallback_routing(self) -> None:
        cfg = inkwash_cli.load_defaults()
        content = "第一段绿段。\n\n第二段有明显的AI味。\n\n第三段绿段。"
        raw = {
            "chars": len(content),
            "segment_ai_prob": 0.85,
            "window_265": {
                "count": 1,
                "avg_ai_prob": 0.85,
                "max_ai_prob": 0.85,
                "pass_rate_lt05": 0.0,
                "windows": [
                    {
                        "index": 1,
                        "chars": 11,
                        "start_char": content.index("第二段"),
                        "end_char": content.index("第二段") + 11,
                        "ai_prob": 0.85,
                        "preview": "第二段",
                    }
                ],
            },
        }
        aligned = inkwash_cli.align_scan_response(content, raw, cfg)
        self.assertEqual(aligned["windows"][0]["paragraphs"], [2])

        # Default mode is engine-auto -> goes straight to engine_direct
        r_default = inkwash_cli.compute_routing(aligned, cfg, attempt=0)
        self.assertEqual(r_default["route"], "engine_direct")

        # Explicit llm-first mode -> llm_self_fix until max_llm_attempts, then engine_direct
        llm_cfg = {**cfg, "inkwash_mode": "llm-first"}
        r0 = inkwash_cli.compute_routing(aligned, llm_cfg, attempt=0)
        self.assertEqual(r0["route"], "llm_self_fix")
        r2 = inkwash_cli.compute_routing(aligned, llm_cfg, attempt=2)
        self.assertEqual(r2["route"], "engine_direct")

    def test_fidelity_compound_wo_new_redlines_and_localized_audit_effectiveness(self) -> None:
        orig = "上午林晚舟把药包藏进木柜里面。“快走！”他压低声音说。"
        clean = "上午林晚舟自我克制地把药包塞进木柜里头，嘴上只是催促：“快走！”"
        diff_clean = inkwash_cli.compute_fidelity_diff(orig, clean, ["林晚舟"])
        self.assertIsNone(diff_clean["pronoun_leak"])
        self.assertIsNone(diff_clean["quote_structure_break"])
        self.assertEqual(diff_clean["locative_shift"], [])

        # Localized audit without jev_before (similarity >= 0.86, seg_after = 0.55) must pass and format N/A
        eff_local = inkwash_cli.evaluate_rewrite_effectiveness(
            jev_before=None,
            jev_after={"segment_ai_prob": 0.55},
            similarity=0.95,
            fidelity_diff=diff_clean,
        )
        self.assertTrue(eff_local["effective"])
        self.assertNotIn("None", eff_local["reason"])
        self.assertIn("N/A→0.55", eff_local["reason"])

        # Quotes broken + locative flip + pause tic spike -> prominent warning, NOT whole-chapter hard reject
        broken = (
            "林晚舟没有立刻回答。他静了一瞬，又顿了一下，把药包搁在木柜上面。“快走！他说。"
        )
        diff_bad = inkwash_cli.compute_fidelity_diff(orig, broken, ["林晚舟"])
        self.assertIsNotNone(diff_bad["quote_structure_break"])
        self.assertIsNotNone(diff_bad["pause_tic_spike"])
        self.assertEqual(diff_bad["locative_shift"], [{"noun": "木柜", "before": "IN", "after": "ON"}])
        eff = inkwash_cli.evaluate_rewrite_effectiveness(fidelity_diff=diff_bad)
        self.assertTrue(eff["effective"])
        self.assertEqual(eff["grade"], "improved_with_fidelity_warnings")
        self.assertIn("重点核查", eff["reason"])

        # Short 1st-person POV drop -> prominent warning, NOT whole-chapter hard reject
        fp_orig = "我推开木门走了进去，我又回头看了一眼院子。"
        fp_out = "林青推开木门走了进去，又回头看了一眼院子。"
        diff_fp = inkwash_cli.compute_fidelity_diff(fp_orig, fp_out)
        self.assertEqual(diff_fp["first_person_drop"], {"before": 2, "after": 0})
        eff_fp = inkwash_cli.evaluate_rewrite_effectiveness(fidelity_diff=diff_fp)
        self.assertTrue(eff_fp["effective"])
        self.assertEqual(eff_fp["grade"], "improved_with_fidelity_warnings")

        # Long 3rd-person chapter with 3 stray 「我」 does not false-fire first_person_drop
        long_3rd = "林晚舟沿着石板路往渡口走去，雨丝细密。" * 120
        diff_long = inkwash_cli.compute_fidelity_diff(
            long_3rd + "不行，我得赶紧走，我没时间了，我真来不及了。",
            long_3rd + "不行，得赶紧走，没时间了，真来不及了。",
        )
        self.assertIsNone(diff_long["first_person_drop"])

    def test_shared_quote_pairing_fixtures_and_snippet_relocation(self) -> None:
        fixture_path = (
            Path(__file__).resolve().parents[3]
            / "packages"
            / "core"
            / "src"
            / "inkwash"
            / "quote-pairing.fixtures.json"
        )
        fixtures = json.loads(fixture_path.read_text(encoding="utf-8"))
        self.assertGreaterEqual(len(fixtures), 8)
        for case in fixtures:
            diff = inkwash_cli.compute_fidelity_diff(case["orig"], case["out"])
            qb = diff["quote_structure_break"]
            self.assertEqual(
                qb is not None,
                case["expectNewQuoteBreak"],
                msg=f"Fixture mismatch for {case['name']}: qb={qb}",
            )
            actual_paras = sorted({item["paragraph"] for item in (qb or {}).get("issues", [])})
            self.assertEqual(
                actual_paras,
                case["expectIssueParagraphs"],
                msg=f"Fixture paragraph mismatch for {case['name']}: qb={qb}",
            )

        # Text-anchored relocation handles shifted & out-of-range paragraph hint
        chapter = "第一段开场白。\n\n第二段里老周压低声音说道打机锋？“当心让人听见外面的动静。\n\n第三段收尾。"
        applied = inkwash_cli.apply_snippet_edits(
            chapter,
            [
                {
                    "paragraph": 12,
                    "oldText": "打机锋？“当心让人听见",
                    "newText": "打机锋？当心让人听见",
                }
            ],
        )
        self.assertEqual(applied["touched_paragraphs"], [2])
        self.assertEqual(applied["relocations"], [{"index": 0, "from": 12, "to": 2}])
        self.assertIn("打机锋？当心让人听见外面的动静。", applied["content"])

        # Short (<4 non-punct chars) snippet does NOT blindly auto-relocate
        with self.assertRaisesRegex(ValueError, "有效字符不足 4 字"):
            inkwash_cli.apply_snippet_edits(
                chapter,
                [{"paragraph": 1, "oldText": "收尾。", "newText": "结束。"}],
            )


class TransportMockTests(unittest.TestCase):
    def test_direct_gateway_index_batch_pairing_and_cross_origin_redirect_strip(self) -> None:
        calls: list[tuple[str, str]] = []
        auth_headers: list[str | None] = []
        batch_bodies: list[dict] = []
        redirect_target_auth: list[str | None] = []

        class RedirectTargetHandler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: object) -> None:  # noqa: A002
                return

            def do_GET(self) -> None:
                redirect_target_auth.append(self.headers.get("Authorization"))
                data = json.dumps({"chars": 30, "segment_ai_prob": 0.11}).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        target_srv = ThreadingHTTPServer(("127.0.0.1", 0), RedirectTargetHandler)
        t_target = threading.Thread(target=target_srv.serve_forever, daemon=True)
        t_target.start()
        target_url = f"http://127.0.0.1:{target_srv.server_address[1]}"

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: object) -> None:  # noqa: A002
                return

            def do_GET(self) -> None:
                calls.append(("GET", self.path))
                if self.path == "/health":
                    self._json(200, {"status": "ok", "version": "dynamic-test", "rewriter": "m1"})
                elif self.path == "/api/inkwash/health":
                    self._json(200, {"ok": True, "status": "ready", "service": {"version": "gw-test"}})
                elif self.path == "/api/inkwash/jobs/job_1%2F..%2Fcheck":
                    self._json(
                        200,
                        {
                            "jobId": "job_1/../check",
                            "status": "completed",
                            "result": {"rewritten_text": "改写完成的正文段落测试内容。"},
                        },
                    )
                else:
                    self._json(404, {"error": "not found"})

            def do_POST(self) -> None:
                calls.append(("POST", self.path))
                if self.path == "/v1/jev/scan":
                    auth_headers.append(self.headers.get("Authorization"))
                    if self.headers.get("X-Test-Redirect") == "1":
                        self.send_response(302)
                        self.send_header("Location", f"{target_url}/v1/jev/scan")
                        self.end_headers()
                        return
                    if self.headers.get("X-Test-Redirect") == "file":
                        self.send_response(302)
                        self.send_header("Location", "file:///etc/passwd")
                        self.end_headers()
                        return
                    if self.headers.get("X-Test-Redirect") == "http-remote":
                        self.send_response(302)
                        self.send_header("Location", "http://192.0.2.99:8080/leak")
                        self.end_headers()
                        return
                    self._json(200, {"chars": 30, "segment_ai_prob": 0.12})
                elif self.path == "/v1/rewrite/surgical-batch":
                    length = int(self.headers.get("Content-Length") or "0")
                    raw_body = self.rfile.read(length).decode("utf-8") if length > 0 else "{}"
                    batch_bodies.append(json.loads(raw_body))
                    # Out-of-order batch results: index 1 arrives before index 0
                    self._json(
                        200,
                        {
                            "count": 2,
                            "results": [
                                {"index": 1, "rewritten_text": "第三段已定点精修完成。"},
                                {"index": 0, "rewritten_text": "第一段已定点精修完成。"},
                            ],
                        },
                    )
                elif self.path == "/api/inkwash/jobs/rewrite":
                    self._json(202, {"jobId": "job_1/../check", "status": "queued"})
                else:
                    self._json(404, {"error": "not found"})

            def _json(self, code: int, payload: dict) -> None:
                data = json.dumps(payload).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        t = threading.Thread(target=server.serve_forever, daemon=True)
        t.start()
        try:
            url = f"http://127.0.0.1:{server.server_address[1]}"
            cfg_direct = inkwash_cli.load_defaults()
            cfg_direct["transport"] = "direct"
            cfg_direct["base_url"] = url
            client_d = inkwash_cli.InkwashTransport(cfg_direct, "test-tok")
            self.assertEqual(client_d.health()["service"]["version"], "dynamic-test")
            self.assertEqual(
                client_d.scan("这是一段足够长度的中文正文用于测试扫描接口。")["segment_ai_prob"],
                0.12,
            )

            # Cross-origin redirect must strip Authorization header, and file:// redirect must fail
            _, redir_res = client_d._request_json(
                "POST",
                "/v1/jev/scan",
                body={"text": "测试"},
                extra_headers={"X-Test-Redirect": "1"},
            )
            self.assertEqual(redir_res["segment_ai_prob"], 0.11)
            self.assertEqual(redirect_target_auth, [None])
            with self.assertRaises((ValueError, RuntimeError)):
                client_d._request_json(
                    "POST",
                    "/v1/jev/scan",
                    body={"text": "测试"},
                    extra_headers={"X-Test-Redirect": "file"},
                )
            with self.assertRaisesRegex(ValueError, "非回环明文 HTTP"):
                client_d._request_json(
                    "POST",
                    "/v1/jev/scan",
                    body={"text": "测试"},
                    extra_headers={"X-Test-Redirect": "http-remote"},
                )

            # Out-of-order surgical-batch pairing via cmd_patch
            with tempfile.TemporaryDirectory() as tmp:
                chapter_file = Path(tmp) / "chap.txt"
                out_file = Path(tmp) / "out.txt"
                global_cfg = Path(tmp) / "cfg.json"
                chapter_file.write_text(
                    "第一段原始红段需要精修。\n\n第二段绿色段落保持原样不动。\n\n第三段原始红段也需要精修。",
                    encoding="utf-8",
                )
                global_cfg.write_text(
                    json.dumps({"transport": "direct", "base_url": url, "api_key": "test-tok"}),
                    encoding="utf-8",
                )
                rc = inkwash_cli.main(
                    [
                        "patch",
                        "--config",
                        str(global_cfg),
                        str(chapter_file),
                        "--paras",
                        "1,3",
                        "--lock-facts",
                        "--repair-notes",
                        "锁定时间与人名",
                        "--out",
                        str(out_file),
                        "--no-guard",
                    ]
                )
                self.assertEqual(rc, 0)
                self.assertEqual(
                    out_file.read_text(encoding="utf-8"),
                    "第一段已定点精修完成。\n\n第二段绿色段落保持原样不动。\n\n第三段已定点精修完成。",
                )
                self.assertEqual(len(batch_bodies), 1)
                sent_items = batch_bodies[0]["items"]
                self.assertEqual(sent_items[0]["source_reference"], "第一段原始红段需要精修。")
                self.assertEqual(sent_items[1]["source_reference"], "第三段原始红段也需要精修。")
                self.assertEqual(sent_items[0]["repair_notes"], "锁定时间与人名")
                self.assertIn("第二段绿色段落保持原样不动。", sent_items[0]["next_context"])

                # CLI replace-snippets end-to-end with soft revert warning (never hard-rejects)
                fixed_file = Path(tmp) / "fixed.txt"
                pre_engine_file = Path(tmp) / "pre_engine.txt"
                pre_engine_file.write_text(
                    "第一段原始红段需要精修，包含连续十六个以上原始AI句式片段用来测试软提醒。\n\n第二段绿色段落保持原样不动。",
                    encoding="utf-8",
                )
                rc_snip = inkwash_cli.main(
                    [
                        "replace-snippets",
                        str(out_file),
                        "--edits",
                        json.dumps(
                            [
                                {
                                    "paragraph": 1,
                                    "oldText": "第一段已定点精修完成。",
                                    "newText": "第一段原始红段需要精修，包含连续十六个以上原始AI句式片段用来测试软提醒。",
                                }
                            ],
                            ensure_ascii=False,
                        ),
                        "--orig",
                        str(pre_engine_file),
                        "--out",
                        str(fixed_file),
                    ]
                )
                self.assertEqual(rc_snip, 0)
                self.assertIn(
                    "包含连续十六个以上原始AI句式片段用来测试软提醒",
                    fixed_file.read_text(encoding="utf-8"),
                )
                self.assertIn("第二段绿色段落保持原样不动。", fixed_file.read_text(encoding="utf-8"))

            cfg_gw = inkwash_cli.load_defaults()
            cfg_gw["transport"] = "gateway"
            cfg_gw["base_url"] = url
            client_gw = inkwash_cli.InkwashTransport(cfg_gw, "")
            self.assertEqual(client_gw.health()["service"]["version"], "gw-test")
            rw = client_gw.rewrite("这是一段足够长度的中文正文用于测试网关整章任务。")
            self.assertIn("改写完成", rw["rewritten_text"])
        finally:
            server.shutdown()
            server.server_close()
            target_srv.shutdown()
            target_srv.server_close()

        self.assertEqual(
            auth_headers,
            ["Bearer test-tok", "Bearer test-tok", "Bearer test-tok", "Bearer test-tok"],
        )
        self.assertIn(("GET", "/api/inkwash/jobs/job_1%2F..%2Fcheck"), calls)

    def test_gateway_bearer_auth_and_engine_warming_cooldown_handling(self) -> None:
        state = {"gw_scan_calls": 0, "gw_health_calls": 0, "v1_scan_calls": 0, "v1_health_calls": 0}
        seen_auth: list[tuple[str, str | None, str | None]] = []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: object) -> None:  # noqa: A002
                return

            def do_GET(self) -> None:
                seen_auth.append(
                    (self.path, self.headers.get("Authorization"), self.headers.get("X-Inkwash-Model"))
                )
                if self.path.startswith("/api/inkwash/health"):
                    state["gw_health_calls"] += 1
                    if state["gw_health_calls"] == 1:
                        self._json(
                            200,
                            {"ok": True, "status": "initializing", "state": "warming", "retryAfterMs": 20},
                        )
                    else:
                        self._json(200, {"ok": True, "status": "ready", "state": "warm", "cached": True})
                elif self.path.startswith("/health"):
                    # Simulate hosted /v1 facade that exposes /v1/health rather than /health
                    self._json(404, {"error": "not found"})
                elif self.path.startswith("/v1/health"):
                    state["v1_health_calls"] += 1
                    self._json(200, {"ok": True, "status": "ready", "state": "warm", "cached": True})
                else:
                    self._json(404, {"error": "not found"})

            def do_POST(self) -> None:
                seen_auth.append(
                    (self.path, self.headers.get("Authorization"), self.headers.get("X-Inkwash-Model"))
                )
                if self.path == "/api/inkwash/scan":
                    state["gw_scan_calls"] += 1
                    if state["gw_scan_calls"] == 1:
                        self._json(
                            503,
                            {
                                "code": "ENGINE_WARMING",
                                "state": "warming",
                                "retryAfterMs": 20,
                                "error": "引擎正处于冷却唤醒阶段",
                            },
                        )
                    else:
                        self._json(200, {"data": {"chars": 24, "segment_ai_prob": 0.09}})
                elif self.path == "/api/inkwash/surgical-batch":
                    self._json(
                        503,
                        {
                            "code": "ENGINE_COOLDOWN",
                            "state": "cooldown_error",
                            "retryAfterMs": 15000,
                            "error": "引擎健康检测失败，冷却退避中",
                        },
                    )
                elif self.path == "/v1/jev/scan":
                    state["v1_scan_calls"] += 1
                    if state["v1_scan_calls"] == 1:
                        self._json(
                            503,
                            {
                                "code": "ENGINE_WARMING",
                                "state": "warming",
                                "retryAfterMs": 20,
                                "error": "引擎正处于冷却唤醒阶段",
                            },
                        )
                    else:
                        self._json(200, {"chars": 24, "segment_ai_prob": 0.07})
                else:
                    self._json(404, {"error": "not found"})

            def _json(self, code: int, payload: dict) -> None:
                data = json.dumps(payload).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        t = threading.Thread(target=server.serve_forever, daemon=True)
        t.start()
        try:
            url = f"http://127.0.0.1:{server.server_address[1]}"
            # 1. Gateway mode with Bearer API Key + ENGINE_WARMING auto-wait/retry + ENGINE_COOLDOWN fail-fast
            cfg_gw = inkwash_cli.load_defaults()
            cfg_gw["transport"] = "gateway"
            cfg_gw["base_url"] = url
            cfg_gw["model_id"] = "primary-node"
            client_gw = inkwash_cli.InkwashTransport(cfg_gw, "iw_live_testkey123")
            scan_res = client_gw.scan("测试网关模式携带 Bearer 密钥与冷却唤醒重试。")
            self.assertEqual(scan_res["segment_ai_prob"], 0.09)
            self.assertEqual(state["gw_scan_calls"], 2)
            self.assertEqual(state["gw_health_calls"], 2)

            with self.assertRaisesRegex(RuntimeError, "引擎冷却退避中.*15s"):
                client_gw.surgical_batch([{"text": "测试冷却退避失败快速返回。"}])

            # 2. Direct mode pointed at hosted /v1 facade (/health -> 404 -> /v1/health fallback + warmup retry)
            cfg_v1 = inkwash_cli.load_defaults()
            cfg_v1["transport"] = "direct"
            cfg_v1["base_url"] = url
            client_v1 = inkwash_cli.InkwashTransport(cfg_v1, "iw_live_testkey123")
            v1_res = client_v1.scan("测试直连兼容 /v1 接口冷却唤醒重试。")
            self.assertEqual(v1_res["segment_ai_prob"], 0.07)
            self.assertEqual(state["v1_scan_calls"], 2)
            self.assertEqual(state["v1_health_calls"], 1)
        finally:
            server.shutdown()
            server.server_close()

        # Verify Authorization: Bearer iw_live_... was sent on gateway & v1 calls
        gw_auth = [a for p, a, _ in seen_auth if p.startswith("/api/inkwash/")]
        self.assertTrue(gw_auth and all(a == "Bearer iw_live_testkey123" for a in gw_auth))
        gw_models = [m for p, _, m in seen_auth if p.startswith("/api/inkwash/")]
        self.assertTrue(gw_models and all(m == "primary-node" for m in gw_models))
        v1_auth = [a for p, a, _ in seen_auth if p.startswith("/v1/")]
        self.assertTrue(v1_auth and all(a == "Bearer iw_live_testkey123" for a in v1_auth))

    def test_v24_physical_profile_draft_diagnosis_and_rewrite_mode_forwarding(self) -> None:
        ai_bloat = (
            "冰凉的灯光洒在潮湿的地面上，空气中弥漫着铁锈味与寒意。\n\n"
            "他贴着墙角，目光扫过昏黄的阴影，指尖微微发凉，将口中略显干涩的半块黑面包吞了下去。\n\n"
            "她没有立刻说话，静了一瞬，嘴角勾起一抹微凉的弧度。\n\n"
            "“你听到了吗？”他问。\n\n"
            "“听到了。”她说。\n\n"
            "“那现在怎么办？”他又问。\n\n"
            "“先别动。”她答。\n"
        )
        diag = inkwash_cli.classify_draft_condition(
            ai_bloat,
            scan_summary={"segment_ai_prob": 0.12, "window_max_ai_prob": 0.21},
        )
        self.assertEqual(diag["condition"], "heavy_ai_bloat")
        self.assertEqual(diag["recommended_fidelity_mode"], "reconstruct")
        self.assertTrue(diag["false_green_risk"])
        self.assertGreaterEqual(diag["profile"]["jiang_count"], 1)
        self.assertGreater(diag["profile"]["sensory_camera_10k"], 55)
        self.assertGreater(diag["profile"]["pingpong_runs_10k"], 0)

        restrained = inkwash_cli.detect_coarse_register(
            "陛下在朝堂上召见宗门长老与师尊，灵气在殿中翻涌，旧街洋行与衙门掌柜皆不敢作声。"
        )
        self.assertEqual(restrained["register"], "restrained")
        light = inkwash_cli.detect_coarse_register(
            "叮咚，系统面板弹出属性提示，打工社畜看着离谱的副本攻略忍不住疯狂吐槽好家伙。"
        )
        self.assertEqual(light["register"], "light")

        captured: list[dict[str, object]] = []

        class RewriteHandler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: object) -> None:  # noqa: A002
                return

            def do_POST(self) -> None:
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8"))
                captured.append(body)
                resp = json.dumps({"rewritten_text": "改写完成的正文内容。"}).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(resp)))
                self.end_headers()
                self.wfile.write(resp)

        server = ThreadingHTTPServer(("127.0.0.1", 0), RewriteHandler)
        t = threading.Thread(target=server.serve_forever, daemon=True)
        t.start()
        try:
            cfg = inkwash_cli.load_defaults()
            cfg["transport"] = "direct"
            cfg["base_url"] = f"http://127.0.0.1:{server.server_address[1]}"
            client = inkwash_cli.InkwashTransport(cfg, "test-tok")
            client.rewrite(
                "一段用来测试保真模式与门禁参数透传的小说正文。",
                fidelity_mode="reconstruct",
                lora2_gate_mode="soft",
            )
        finally:
            server.shutdown()
            server.server_close()

        self.assertEqual(len(captured), 1)
        self.assertEqual(captured[0].get("fidelity_mode"), "reconstruct")
        self.assertEqual(captured[0].get("lora2_gate_mode"), "soft")


if __name__ == "__main__":
    unittest.main()
