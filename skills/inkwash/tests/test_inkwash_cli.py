#!/usr/bin/env python3
"""Unit and mock-HTTP tests for inkwash CLI."""
from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent.parent / "scripts"
sys.path.insert(0, str(SCRIPTS_DIR))

import inkwash_cli  # noqa: E402


class InkwashCliConfigTests(unittest.TestCase):
    def test_4_layer_config_precedence_and_redaction(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            global_cfg = root / "global.json"
            global_cfg.write_text(
                json.dumps({"base_url": "https://global.example.test", "inkwash_mode": "engine-auto"}),
                encoding="utf-8",
            )
            proj_dir = root / "proj" / "sub"
            proj_dir.mkdir(parents=True)
            (root / "proj" / ".git").mkdir()
            (root / "proj" / ".inkwash.json").write_text(
                json.dumps({"target_level": "all-green", "api_key": "super-secret-xyz"}),
                encoding="utf-8",
            )
            (proj_dir / ".inkwash.env").write_text(
                "INKWASH_MODE=llm-first\nINKWASH_SINGLE_CHAPTER_MAX_CHARS=12000\n",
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
            self.assertEqual(inkwash_cli.redact_secret("err: super-secret-xyz!", "super-secret-xyz"), "err: [REDACTED]!")


class SingleChapterAndSplicingTests(unittest.TestCase):
    def test_rejects_multi_chapter_and_overlong_input(self) -> None:
        body1 = "第一段测试正文。" * 60
        multi = f"第1章 初入江湖\n\n{body1}\n\n第2章 风波骤起\n\n{body1}"
        with self.assertRaisesRegex(ValueError, "多章拼接标题"):
            inkwash_cli.validate_single_chapter(multi)
        # --force-single bypasses heading heuristic when warranted
        info = inkwash_cli.validate_single_chapter(multi, force_single=True)
        self.assertGreater(info["chars"], 500)

        with self.assertRaisesRegex(ValueError, "超过单章上限"):
            inkwash_cli.validate_single_chapter("甲" * 16000, max_chars=15000)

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

        r0 = inkwash_cli.compute_routing(aligned, cfg, attempt=0)
        self.assertEqual(r0["route"], "llm_self_fix")
        r2 = inkwash_cli.compute_routing(aligned, cfg, attempt=2)
        self.assertEqual(r2["route"], "engine_direct")

    def test_fidelity_compound_wo_and_new_redlines(self) -> None:
        orig = "上午林晚舟把药包藏进木柜里面。“快走！”他压低声音说。"
        clean = "上午林晚舟自我克制地把药包塞进木柜里头，嘴上只是催促：“快走！”"
        diff_clean = inkwash_cli.compute_fidelity_diff(orig, clean, ["林晚舟"])
        self.assertIsNone(diff_clean["pronoun_leak"])
        self.assertIsNone(diff_clean["quote_structure_break"])
        self.assertEqual(diff_clean["locative_shift"], [])

        # Quotes broken + locative flip + pause tic spike
        broken = (
            "林晚舟没有立刻回答。他静了一瞬，又顿了一下，把药包搁在木柜上面。“快走！他说。"
        )
        diff_bad = inkwash_cli.compute_fidelity_diff(orig, broken, ["林晚舟"])
        self.assertIsNotNone(diff_bad["quote_structure_break"])
        self.assertIsNotNone(diff_bad["pause_tic_spike"])
        self.assertEqual(diff_bad["locative_shift"], [{"noun": "木柜", "before": "IN", "after": "ON"}])
        eff = inkwash_cli.evaluate_rewrite_effectiveness(fidelity_diff=diff_bad)
        self.assertFalse(eff["effective"])
        self.assertEqual(eff["grade"], "fidelity_degraded")

        # 1st-person POV drop
        fp_orig = "我推开木门走了进去，我又回头看了一眼院子。"
        fp_out = "林青推开木门走了进去，又回头看了一眼院子。"
        diff_fp = inkwash_cli.compute_fidelity_diff(fp_orig, fp_out)
        self.assertEqual(diff_fp["first_person_drop"], {"before": 2, "after": 0})
        eff_fp = inkwash_cli.evaluate_rewrite_effectiveness(fidelity_diff=diff_fp)
        self.assertFalse(eff_fp["effective"])


class TransportMockTests(unittest.TestCase):
    def test_direct_and_gateway_transports_over_local_http(self) -> None:
        calls: list[tuple[str, str]] = []
        auth_headers: list[str | None] = []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: object) -> None:  # noqa: A002
                return

            def do_GET(self) -> None:
                calls.append(("GET", self.path))
                if self.path == "/health":
                    self._json(200, {"status": "ok", "version": "dynamic-test", "rewriter": "m1"})
                elif self.path == "/api/inkwash/health":
                    self._json(200, {"ok": True, "status": "ready", "service": {"version": "gw-test"}})
                elif self.path.startswith("/api/inkwash/jobs/"):
                    self._json(
                        200,
                        {
                            "jobId": "job_1",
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
                    self._json(200, {"chars": 30, "segment_ai_prob": 0.12})
                elif self.path == "/api/inkwash/jobs/rewrite":
                    self._json(202, {"jobId": "job_1", "status": "queued"})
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
            self.assertEqual(client_d.scan("这是一段足够长度的中文正文用于测试扫描接口。")["segment_ai_prob"], 0.12)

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

        self.assertEqual(auth_headers, ["Bearer test-tok"])
        self.assertIn(("GET", "/health"), calls)
        self.assertIn(("POST", "/v1/jev/scan"), calls)
        self.assertIn(("POST", "/api/inkwash/jobs/rewrite"), calls)


if __name__ == "__main__":
    unittest.main()
