---
name: inkwash
description: 中文小说去 AI 味诊断、局部精修与保真审计工具包。支持单章检测、引擎自动去味与 llm-first 缺陷定位自改、定点段落去味洗味、精确子串保真修补（replace-snippets）与改后保真校验；完全配置驱动、动态适配后端模型版本。当用户要求检测章节 AI 味、优化/去味/润色单个小说章节、做保真 diff 审计或切换去味策略时使用本 skill。
---

# `inkwash`：单章去 AI 味与保真审计工作流

> **与 Web 端共享 `@inkwash/core` 路由/阈值/审计逻辑及下方核心协作纪律（单一真值源自动同步）；CLI 最小命令与按需参考手册为 Skill 独有。**
> 11 类病灶改法与反 AI 套话细则仅在 `llm-only`/`llm-first` 或用户明确要求去水/拆改结构时按需查阅 [references/ai_defects.md](references/ai_defects.md)，普通 `engine-auto` 流程无需读取。

## 一、核心协作纪律（与 Web 端同步）

<!-- BEGIN:SHARED_CORE_DISCIPLINE -->
1. **用户意愿优先与单章边界**：
   - 每次仅处理**单章**正文，严禁拼接多章；超过 30 段长章按需读取指定段号或关键词，避免无效通读。
   - 路由建议（含 `keep` / `targetMet=true`）仅决定自动流程何时停下，**用户明确要求修改的段落必须直接执行，严禁拒绝或劝退**。
2. **默认 `engine-auto` 主线：先核事实、不擅自润色/叠洗、洗不动即汇报**：
   - **第一顺位先核事实**：整章精修完成后，优先对照最初原稿与保真雷达核查并修复客观硬伤（L1 硬事实错误与明显病句），不追着检测残留的零星红窗立刻二洗三洗（检测存在误报，反复把已洗半成品喂回引擎叠洗易引发译制腔与语义漂移）。
   - **严禁替去味引擎代洗 AI 味、默认不主动润色**：去味引擎洗不动的顽固红段，外置大模型直接重写或润色同样洗不绿，反而会引入大模型指纹导致回红。**除非用户明确要求改写/润色，严禁主动对正文做“拆定语/去播报/精简铺陈/文风润色”式整句改写**。
   - **取消自动二次整章叠洗、洗不动即停手汇报**：整章精修默认仅跑 **1 轮**；后续自动局部/区段补洗默认最多 **1 轮**（且严禁改动已过检绿段）。一旦补洗触发 `rejected_no_gain` 或收益停滞，**立刻停手把顽固段号与实况汇报给作者拍板**，严禁原地重试或用助手自改与检测器打乒乓。
   - **必须先经用户明确确认的结构拆改与高密稿预脱脂闭环**：严禁未经用户明确确认擅自对正文做 25%–30% 大幅删减。遇到满屏 `【】` 面板框、重度注水空镜，或颜色材质连缀/五感打卡/无关静默道具扎堆且单靠去味引擎洗不动的高密修饰 AI 稿时，**必须先停手向作者说明原因并征得明确同意**（或由作者在需求中直接明确指令拆改/脱脂），获准后再执行：**先由助手守住全部 L1 硬事实与核心剧情/对白，脱脂瘦身 25%–30%（删冗余修饰、空洞比喻、报幕微动作与无关静默道具）并复核 L1 硬事实（数字、人名、称谓、因果、极性、主被动零丢失），随后必须交去味引擎洗 1 轮表层指纹，再仅对残余标红小窗补 ≤1 次局部精修**，严禁外置助手脱脂改完不经引擎直接收工。
3. **保真审计范围与大小硬伤双通道**：
   - **只修 L1 硬事实与明显次生病句，严禁回贴 L3 装饰废料**：L1 硬事实包括数字/时间/金额、人名/称谓、核心道具与推理伏笔、肯定/否定极性、主被动/说话人归属、凭空加对白或把叙述/独白改成对白、关键剧情因果缺失或杜撰、粗口窜味、引号/括号配对与糊墙；次生病句包括机翻残句与角色台词语气严重失真。引擎洗淡或删掉的原稿 L3 装饰废料（复合气味、长定语、微动作套话等）属正向去味，**严禁填回原稿**。
   - **极小硬伤**（改几个字/修错词/补引号）：直接原地精确子串替换即收工，不再调引擎。
   - **中/大硬伤**（缺失整句剧情、因果颠倒、多句语义崩坏）：先由助手把这 **1–3 个问题段** 的事实彻底改对，随后**仅针对这 1–3 段**补 **1 次** 带事实锁定的局部精修洗味后收口；**严禁把事实仍写错的残稿直接丢给去味引擎**。
   - **绿段保护**：严禁顺手润色污染绿段；若误改导致绿段退化告警，立即按祖先版本字节级复原后仅做最小词级修补。
4. **辅助观察哨兵（`observe_only`）与 `假绿高危窗`**：
   - 辅助观察哨兵仅作风险预警，**严禁把辅助底线哨兵当作刷分目标**反复循环调用去味引擎盲刷。
   - 报出 `【⚠️ 假绿高危窗】` 时：① 主指标已达标且用户未要求深改 → 正常收口并在汇报中点明段号交由作者决定；② 用户要求处理 → 先由助手做语义去装饰/去空镜，随后最多对刚改动的 1–3 段补 **1 次** 局部洗味。
5. **止损与模式边界**：
   - 整章客观硬伤核清且 `targetMet=true`（或整段异味 `< 0.10` 且短窗过检率 `>= 85%`）即收口汇报，不死磕孤立单窗或次要病灶；严禁对完全相同的正文区间用相同参数重复抽奖。
   - `llm-only` 模式下禁止调用去味引擎；`llm_trim_then_engine` 仅做结构减法不润色辞藻，随后立即交由去味引擎处理。
<!-- END:SHARED_CORE_DISCIPLINE -->

## 二、CLI 专属配置与执行约束

- **配置优先级（零写死版本/地址/密钥）**：`CLI 参数 > INKWASH_* 环境变量 > 项目目录 .inkwash.json / .inkwash.env（仅允许策略/阈值字段，禁止覆盖端点或密钥） > 全局 ~/.config/inkwash/config.json（或 $INKWASH_CONFIG） > config/defaults.json`。了解在线版本请运行 `health`，严禁硬编码版本号或端点。
- **单章长度护栏**：CLI 默认单章上限 `15000` 字（接口硬上限 `30000` 字），自动拦截多章拼接文本。
- **未推进退出码**：`patch` 未产生有效降分时返回非 `0` 退出码 `4` 并拒绝覆盖文件，遇此情况切勿重复盲抽，直接向用户汇报。
- **重度注水 / 高密修饰 AI 稿与可选参数**：遇 `heavy_ai_bloat` 或高密修饰/静默道具清单稿（单跑引擎易留大红块），在用户授权后可先锁 L1 硬事实脱脂瘦身 25%–30%（删颜色材质堆砌、五感打卡与无关静默道具），再交引擎洗表层（大删重构可切 `--fidelity-mode reconstruct`，默认 `preserve`），最后仅对残余标红小窗补 ≤1 次 `patch`；可选透传 `locked_facts`、`register_hint` 及 `--lora2-gate-mode soft|audit_only|hard`（默认 `soft`）。

## 三、标准单章作业流程（默认 `engine-auto`）

```text
单章正文
  └─▶ 1. scan <chapter.txt>                 # 获取段号级 problem_spots、路由建议与辅助观察哨兵
        ├─ route == keep                   # 已达标（若有【⚠️假绿高危窗】汇报段号交由作者决定，禁盲刷引擎）
        ├─ route == engine_direct          # [大面积去味] rewrite <file> --out rw.txt（默认仅 1 轮）
        ├─ route == surgical_only          # [少量红窗] patch <file> --paras 3,7-9 --out rw.txt（最多 1 轮）
        ├─ route == llm_self_fix           # [llm-first/llm-only] 按 problem_spots 改红段后 audit --rescan
        └─ route == llm_trim_then_engine   # 重度注水：先减脂删空镜，再 rewrite --fidelity-mode reconstruct
  └─▶ 2. audit --orig raw.txt --new rw.txt # 第一顺位：客观硬伤与明显病句审计（不主动润色、不擅自二次整章叠洗）
        ├─ 无硬伤                           # 直接收口汇报（若仍剩顽固红窗或引擎推不动，报出段号交由作者决定）
        ├─ 极小硬伤（修词/数字/引号）        # replace-snippets 原地改完即收工，不再调引擎
        └─ 中/大硬伤（1–3 段缺失/因果反）    # 先修对这 1–3 段事实 → 仅对这 1–3 段跑 1 次 patch --lock-facts → 收口汇报
```

## 四、首次配置与常用最小命令（Node.js >= 20）

复制 [config/config.example.json](config/config.example.json) 到 `~/.config/inkwash/config.json` 并填入服务端点与密钥，或导出 `INKWASH_BASE_URL` / `INKWASH_API_KEY`；零依赖独立脚本位于 `scripts/inkwash_cli.mjs`（兼容 `python3 scripts/inkwash_cli.py` 转发）：

```bash
# 1. 查看生效配置 / 探测在线服务与模型版本
node scripts/inkwash_cli.mjs config
node scripts/inkwash_cli.mjs health

# 2. 单章体检（定位红段、物理指纹与路由建议）
node scripts/inkwash_cli.mjs scan chapter.txt --attempt 0

# 3. 整章去味 / 连续红区整洗（--paras 仅改指定区间，绿段逐字不动）
node scripts/inkwash_cli.mjs rewrite chapter.txt --out chapter_rw.txt
node scripts/inkwash_cli.mjs rewrite chapter_rw.txt --paras 34-52 --out chapter_sec.txt

# 4. 改后保真审计 + 可选复检（--prev-scan-json 可抓绿段退化）
node scripts/inkwash_cli.mjs audit --orig chapter.txt --new chapter_rw.txt --rescan --attempt 1

# 5. 局部硬伤原地精确替换（其余字符字节级不动；--orig 开启回贴软提醒）
node scripts/inkwash_cli.mjs replace-snippets chapter_rw.txt \
  --edits '[{"paragraph":33,"oldText":"他也不想要命了","newText":"他不想死"}]' \
  --orig chapter.txt --out chapter_fixed.txt

# 6. 定点局部精修 / 修对 1–3 段事实后锁真洗味
node scripts/inkwash_cli.mjs patch chapter_fixed.txt --paras 9-11 --lock-facts --out chapter_washed.txt

# 7. 按需读取段落与绿段退化一键复原
node scripts/inkwash_cli.mjs inspect chapter_rw.txt --paras 30-40
node scripts/inkwash_cli.mjs inspect chapter_rw.txt --query "关键词" --context 1
node scripts/inkwash_cli.mjs revert-paras chapter_edited.txt --from chapter_rw.txt --paras 12,18 --out chapter_reverted.txt
```

- **常用开关**：`--mode engine-auto|llm-first|llm-only`、`--target balanced|all-green|relaxed|off`、`--fidelity-mode preserve|reconstruct`、`--lora2-gate-mode soft|audit_only|hard`、`--transport direct|gateway`、`--json`。
