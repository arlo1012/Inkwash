---
name: inkwash
description: 中文小说去 AI 味诊断、局部精修与保真审计工具包。支持单章检测、基于 llm-first 的缺陷定位自改、定点段落去味补刀与改后零误杀保真校验；完全配置驱动、动态适配后端模型版本。当用户要求检测章节 AI 味、优化/去味/润色单个小说章节、做保真 diff 审计或切换去味策略时使用本 skill。
---

# `inkwash`：单章去 AI 味与保真审计工作流

> **与 `Inkwash` 共享同一套路由、阈值、段落对齐与保真审计规则。** 本文件保持精炼，仅含操作纪律与最小命令；11 类病灶改法与反 AI 套话细则按需查阅 [references/ai_defects.md](references/ai_defects.md)。

## 一、四条核心纪律（必须遵守）

1. **单次只传单章**：
   - CLI 与后端接口**每次只接受单个章节**（默认上限 `15000` 字，接口硬上限 `30000` 字，自动拦截明显拼接多章标题的文本）。
   - 如果用户给了整本书或多章合集，**先在调用侧按章拆开**，逐章执行。
2. **默认 `llm-first`，完全尊重用户与代理自主权**：
   - 默认模式为 `llm-first`（先 `scan` 定位红段病灶 → 由你或调用方大模型按 `problem_spots` 自主定点改写问题段 → 用 `audit --rescan` 验证并核查保真 → 达到 `max_llm_attempts` 仍未达标才转由后端去味引擎 `patch` / `rewrite` 兜底）。
   - **自主覆盖权**：用户或上层引擎可以通过配置或 `--mode` / `--target` 随时切换 `engine-auto` / `llm-only` / 阈值，也可以绕过路由直接请求 `patch` 或 `rewrite`。**用户的明确指令始终优先于路由建议。**
3. **配置驱动，零写死版本/地址/密钥**：
   - 运行环境由 4 层配置自动读取：`CLI 参数 > INKWASH_* 环境变量 > 项目目录 .inkwash.json / .inkwash.env（仅允许策略/阈值字段，禁止覆盖服务端点或密钥） > 全局 ~/.config/inkwash/config.json（或 $INKWASH_CONFIG）> config/defaults.json`。
   - **严禁把模型版本号或服务端点硬编码进工作流或提示词**；需要了解当前在线模型与服务版本时，运行 `health`。
4. **只改红段不动绿段 + 改后必过保真审计**：
   - 局部自改或 `patch` 时，仅针对标记的问题段（及必要的前后 1–2 段上下文语义核对），**已过检绿段保持逐字不变**。
   - 任何改写完成后，必须用 `audit` 校验人称视角、引号闭合、时间/专名/数字、空间方位与 AI 口癖。

---

## 二、标准单章作业流程（默认 `llm-first`）

```text
单章正文
  └─▶ 1. scan <chapter.txt>                 # 获取段号级 problem_spots 与路由建议
        ├─ route == keep                   # 已达标（除非用户要求继续改特定段）
        ├─ route == llm_self_fix           # [默认优先] 读 problem_spots + 少量上下文
        │     └─ 针对红段自改 → audit --orig raw.txt --new edited.txt --rescan
        ├─ route == surgical_only          # 直接定点补刀：patch <file> --paras 3,7-9
        ├─ route == llm_trim_then_engine   # 先删注水/解释，再 rewrite
        └─ route == engine_direct          # rewrite <file> --out clean.txt
```

---

## 三、常用最小命令（无需长参数）

所有脚本命令默认从配置读取地址、密钥、模式和档位；脚本位于 `scripts/inkwash_cli.py`：

```bash
# 1. 查看生效配置与鉴权状态（不回显密钥）
python3 scripts/inkwash_cli.py config

# 2. 探测远端服务与当前在线模型版本（冷启动可能需 ~120s）
python3 scripts/inkwash_cli.py health

# 3. 单章体检：定位红段病灶与路由建议（可选 --json 供外部引擎解析）
python3 scripts/inkwash_cli.py scan chapter.txt --attempt 0

# 4. 本地保真核对 + 可选一键复检（改后必跑）
python3 scripts/inkwash_cli.py audit --orig chapter.txt --new chapter_edited.txt --rescan --attempt 1

# 5. 仅对指定红段做后端局部精修（其余绿段字节级不变）
python3 scripts/inkwash_cli.py patch chapter.txt --paras 3,7-9 --out chapter_patched.txt

# 6. 整章去味引擎兜底（支持单次覆盖模式/档位）
python3 scripts/inkwash_cli.py rewrite chapter.txt --out chapter_rewritten.txt
```

### 覆盖策略的最小开关（可选）

- 切模式：`--mode llm-first | engine-auto | llm-only`（或在配置文件设置 `"inkwash_mode"`）
- 切档位：`--target balanced | all-green | relaxed | off`（或在配置文件设置 `"target_level"`）
- 切通道：`--transport direct | gateway`（直接请求推理服务，或走 `Inkwash` 网关）
- 机器消费：任何命令追加 `--json` 即可输出结构化 JSON。
