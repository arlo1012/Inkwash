---
name: inkwash
description: 中文小说去 AI 味诊断、局部精修与保真审计工具包。支持单章检测、引擎自动去味与 llm-first 缺陷定位自改、定点段落去味洗味、柔性子串保真修补（replace-snippets）与改后保真校验；完全配置驱动、动态适配后端模型版本。当用户要求检测章节 AI 味、优化/去味/润色单个小说章节、做保真 diff 审计或切换去味策略时使用本 skill。
---

# `inkwash`：单章去 AI 味与保真审计工作流

> **与 `Inkwash` 共享同一套路由、阈值、段落对齐与保真审计规则。** 本文件保持精炼，仅含操作纪律与最小命令；11 类病灶改法与反 AI 套话细则按需查阅 [references/ai_defects.md](references/ai_defects.md)。

## 一、四条核心纪律（必须遵守）

1. **单次只传单章**：
   - CLI 与后端接口**每次只接受单个章节**（默认上限 `15000` 字，接口硬上限 `30000` 字，自动拦截明显拼接多章标题的文本）。
   - 如果用户给了整本书或多章合集，**先在调用侧按章拆开**，逐章执行。
2. **默认 `engine-auto`，完全尊重用户与代理自主权**：
   - 默认模式为 `engine-auto`（先 `scan` 评估 → 孤立红窗直接 `patch`、大面积 AI 味直接 `rewrite` 由专用去味引擎主刀 → 随后进入下方「改后保真双通道闭环」）；也可按需切换为 `llm-first`（先按 `problem_spots` 大模型自改，达上限再转引擎）或 `llm-only`。
   - **自主覆盖权**：用户或上层引擎可以通过配置或 `--mode` / `--target` 随时切换 `engine-auto` / `llm-first` / `llm-only` / 阈值，也可以绕过路由直接请求 `patch` 或 `rewrite`。**用户的明确指令始终优先于路由建议。**
3. **配置驱动，零写死版本/地址/密钥**：
   - 运行环境由 4 层配置自动读取：`CLI 参数 > INKWASH_* 环境变量 > 项目目录 .inkwash.json / .inkwash.env（仅允许策略/阈值字段，禁止覆盖服务端点或密钥） > 全局 ~/.config/inkwash/config.json（或 $INKWASH_CONFIG）> config/defaults.json`。
   - **严禁把模型版本号或服务端点硬编码进工作流或提示词**；需要了解当前在线模型与服务版本时，运行 `health`。
4. **只改红段不动绿段 + 改后客观保真双通道闭环（`verify-fix`）**：
   - 局部自改或 `patch` 时，仅针对标记的问题段（及必要的前后 1–2 段上下文语义核对），**已过检绿段保持逐字不变**。
   - **审计范围严格锁死为客观硬伤与次生语病（严禁把 L3 装饰废料当事实填回）**：引擎改写后先跑 `audit` 核对 **L1 硬事实**——数字/时间/金额、人物专名/称谓、核心道具与伏笔属性、肯定否定极性、主被动/说话人归属、关键剧情/因果缺失或杜撰、粗口窜味与括号配对（`【】`、`“”`），以及引擎偶发洗出的**明显次生机翻/语病/残句**（如“用……的方式确认”“保护住”“调动……催动”等）或**角色核心台词语气严重失真**（如狠辣口吻被洗成客套白开水）。**严禁把引擎已经洗淡或删掉的 L3 非必要 AI 装饰废料（复合气味公式、简历式长定语、`猩红/双眸/眼皮都没眨/不动声色` 等微动作套话）误判为“漏细节”用 `replace-snippets` 还原回原稿**；只要硬事实与语病无误，严禁为了“文采更好”润色绿段。
   - **无细纲 / 有细纲双轨兼容**：用户只提供单章正文（无大纲/人物卡）时，遇 `false_green_risk` 或窗口装饰共现预警可直接从本段正文反推 L1 硬事实与主要说话人 10 字声口特征；若本地工作区存在细纲/人物卡，可按需将本章硬事实与出场角色声口透传入 `locked_facts` / `register_hint` 增强保真。
   - **大小硬伤双通道分工（灵活不设死字数限制，顺着大模型和去味引擎各自长板协作）**：
     - **极小硬伤（通常仅改动 2～8 字，如修时间 `23:45`、改 `帮你→帮我`、`不想要命了→不想死`、删去杜撰词）**：直接用 `replace-snippets` 原地精准替换这几个字即收工（段落其余字符字节级不动），**不再重复调引擎**；
     - **中/大硬伤（缺失整句剧情、因果颠倒、多句语义崩坏，需较大改写）**：① 先由助手放开把这 **1～3 个问题段** 的事实彻底改对（允许这 1～3 段暂时带 AI 味，不设死板字数限制）；② 随后**仅针对这 1～3 个刚大改过事实的段号**调用 **1 次** `patch <edited.txt> --paras <段号> --lock-facts --out <washed.txt>`（自动把刚修对事实的段落作为 `source_reference` 透传给后端锁死保真并洗回全绿），完成后直接停机向用户汇报；
   - **关键禁令与防死循环熔断（P0 止损纪律）**：
     - **主指标达标即停**：一旦 `scan` 显示 `targetMet=true` 且客观事实硬伤已清零，**直接收口交付**；除非用户明确点名要改某段，**严禁**为孤立单段的 `mechanical_pacing` 等次要病灶反复自改复扫；
     - **三阶去味升级阶梯（`engine-auto` 严禁连续手写红窗或手工切 `/tmp` 碎片）**：① 孤立窄红窗用 `patch --paras`（自动合并 ≤440 字相邻区间并启用三探针上下文评分；若未推进/反升会返回非 0 退出码 `4` 拦截写入，**切勿重复盲抽**）；② 连续红区 ≥380 字或 `patch` 打不动时，直接升级调用 **`rewrite <file> --paras <from>-<to>` 执行区段整洗**（自动补 `prev_context` 并原位拼回，区间外绿段逐字不动）；③ 大面积高异味走整章 `rewrite`；极难顽固章首轮后若仍大面积偏红（如短窗过检率 `< 80%`）或 `patch` 触发 `rejected_no_gain` 卡死时，可升级执行 **1 次** `rewrite <rw1.txt> --rounds 2`（可附 `--advisory-notes` 简要关键事实/语境软提示）打穿顽固句法，改完**始终对照最初原稿**做 `audit` 与 `replace-snippets` 定点核修；
     - **专用改写引擎与外部助手分工边界**：专用改写引擎擅长整段/整章彻底打散 AI 味骨架，但**不按自然语言细粒度措辞指令逐条改写**——需要精准修改特定短语、L1 硬事实或“双绿但读感生硬”的局部句子时，由大模型助手直接用 `replace-snippets` / 局部改写完成，勿寄托于引擎 `repair-notes`。
     - **绿段退化自动预警与一键复原**：若复扫报出 `【⚠️ 绿段 AI 味严重退化告警】`，属误改/顺手润色时立刻运行 `revert-paras <cur> --from <base> --paras <段号>` 字节级复原，再改用 `replace-snippets` 最小修词；
     - **严禁把「事实仍然写错的改残稿」直接丢给 `patch` 指望去味引擎自行推翻错稿**（必须先由助手把输入段落事实改对再送洗味）；若 `replace-snippets --orig` 给出大段回贴高 AI 味原稿的软提醒，请顺势走上面「修对事实 → 定点洗味」通道；单章引擎补充精修/洗味闭环累计**最多 2 轮**即停机（`ink wash` 运行时硬熔断，且自动拦截相同正文指纹的重复抽奖），**严禁把全章或超过半数篇幅送进 `patch --lock-facts`**。
     - **可选引擎事实/文风/保真参数（非强制）**：直调 `/v1/rewrite` 或 CLI `rewrite` 时，可按需透传 `locked_facts`（关键人名/金额/术语）、`register_hint`（题材语域）、`--fidelity-mode preserve|reconstruct`（默认 `preserve`；当原稿为重度 AI 注水坏稿且需大删/重构时切 `reconstruct`，只锁数字/专名/硬事实与带锚点核心段，放行空镜与废话删减）及 `--lora2-gate-mode soft|audit_only|hard`（默认 `soft`，在二次择优阶段过滤高杜撰风险候选）。不传时引擎依然完全独立可用。
   - **重度 AI 坏稿 / 主检漏绿识别（`heavy_ai_bloat` 与 `false_green_risk`）**：
     - `scan` 会同步输出零开销**物理指纹诊断**（`draft_diagnosis`：五感/镜头介词打卡、`的` 密度、书面 `将字句`、连续碎乒乓对白、句长节拍器、微停顿口癖、3 档粗语域 `restrained/everyday/light`）。
     - 若物理指纹提示 `heavy_ai_bloat`（尤其是 `false_green_risk=true`：主检测判绿但物理指纹明显 AI 化），不要直接轻洗了事，也不必整章重写：先抽一份 **5–8 条硬事实账本**（人名/称谓/数字/地点/因果结局/关键台词立场），由主模型按「外科手术式导演改稿」精准动手——删五感空镜与冗余旁白、拆散乒乓对白、压公文腔（按作者需要选**精炼瘦身**或**保字数去水换实戏**），再送去味引擎以 `--fidelity-mode reconstruct` 洗去残留 AI 句法指纹，最后对照**硬事实账本**（而非废话原稿）完成 `audit`。
   - **辅助观察哨兵（`observe_only`）与 `【⚠️ 假绿高危窗】` 处置纪律**：
     - 当服务端开启辅助观察哨兵时，`scan` 会额外输出 `辅助观察哨兵(observe_only)` 摘要（辅助底线风险参考 + 辅助上限参考）及 `【⚠️ 假绿高危窗】`（主检测放行但辅助底线风险偏高，高发于去标题章节开篇、五感空镜铺垫与模板化叙述）。
     - **严禁对着辅助底线哨兵刷分**：辅助哨兵仅为观察预警，**禁止为压低辅助底线分对同一区间反复循环调用 `patch` / `rewrite`**（反复对着辅助观察信号盲刷会触发过拟合，反而拉低真实通过率并抬高杜撰风险）。
     - **标准两步处置**：① 主指标已 `targetMet=true` 且用户未要求深改时，直接收口并**在汇报里点出假绿高危段号交由用户拍板**；② 用户要求处理假绿窗时，先由**外置大模型在语义层做去装饰/换实戏改稿**（删五感套话、空镜铺垫、模板开篇与段尾升华），再视情况最多仅对刚改动的 **1–3 段** 跑 **1 次** `patch --paras <段号> --lock-facts` 消残余句法味，完成后直接汇报停机（详见 [references/ai_defects.md](references/ai_defects.md) 第四节）。
   - **长尾硬稿闭环经验**：
     - **禁止外置大模型无差别全章重写**（容易引入新的大模型指纹导致复检回红）；必须保持已绿段落字节级不动，仅对红区动手。
     - **面板框 / 高密数字短章（如 `【】` 系统通告密集章）**：先由助手无损拆除 `【】` / `｜` 面板框并锁死全部 L1 硬事实（人名、数字、金额、施受关系），再送去味引擎以 `--fidelity-mode reconstruct` 洗散骨架（≤2 轮），最后仅用 `replace-snippets` 对照**最初原稿**补齐极少数硬伤与次生语病。
     - **长章连续红区**：优先用 `rewrite --paras <from>-<to>` 集中重洗红区（保留外围绿段不动），剩余孤立红窗补 1 轮 `patch --paras` 即收口；核查时顺手排查跨句/跨段 `不是……。\n\n而是……` 抖机灵骨架与施受/性别代词反转。

---

## 二、标准单章作业流程（默认 `engine-auto`）

```text
单章正文
  └─▶ 1. scan <chapter.txt>                 # 获取段号级 problem_spots、路由建议与辅助观察哨兵/假绿高危窗
        ├─ route == keep                   # 已达标（若有【⚠️假绿高危窗】须在汇报中点出段号交由用户决定，禁盲刷引擎）
        ├─ route == engine_direct          # [默认大面积去味] rewrite <file> --out rw.txt
        ├─ route == surgical_only          # [默认少量红窗] patch <file> --paras 3,7-9 --out rw.txt
        ├─ route == llm_self_fix           # [llm-first/llm-only] 按 problem_spots 改红段后 audit --rescan
        └─ route == llm_trim_then_engine   # 重度注水/坏稿：先列硬事实账本 + 外科手术改稿，再 rewrite --fidelity-mode reconstruct
  └─▶ 2. audit --orig raw.txt --new rw.txt # 客观事实硬伤审计（重度重构时对照硬事实账本；不润色绿段）
        ├─ 无硬伤                           # 直接交付
        ├─ 极小硬伤（2–8 字）               # replace-snippets 原地改完即收工，不再调引擎
        └─ 中/大硬伤（1–3 段缺失/因果反）    # 先放开修对这 1–3 段事实 → 仅对这 1–3 段跑 1 次 patch --lock-facts → 停机汇报
```

---

## 三、首次配置与常用最小命令

### 首次配置（需要 Node.js >= 20）

复制 [config/config.example.json](config/config.example.json) 到 `~/.config/inkwash/config.json` 并填入服务端点与密钥，或直接导出环境变量：

```bash
export INKWASH_BASE_URL="https://<your-inkwash-service>.example.com"
export INKWASH_API_KEY="<your-api-key>"
node scripts/inkwash_cli.mjs config && node scripts/inkwash_cli.mjs health
```

### 常用最小命令（无需长参数）

所有脚本命令默认从配置读取地址、密钥、模式和档位；独立零依赖脚本位于 `scripts/inkwash_cli.mjs`（由 `@inkwash/core` + `@inkwash/cli` 单一事实源打包，兼容 `python3 scripts/inkwash_cli.py` 转发）：

```bash
# 1. 查看生效配置与鉴权状态（不回显密钥）
node scripts/inkwash_cli.mjs config

# 2. 探测远端服务与当前在线模型版本（冷启动可能需 ~120s）
node scripts/inkwash_cli.mjs health

# 3. 单章体检：定位红段病灶与路由建议（可选 --json 供外部引擎解析）
node scripts/inkwash_cli.mjs scan chapter.txt --attempt 0

# 4. 整章去味 / 区段整洗（--paras 仅洗连续红区，自动补上下文，绿段逐字不动）
node scripts/inkwash_cli.mjs rewrite chapter.txt --out chapter_rw.txt
node scripts/inkwash_cli.mjs rewrite chapter_rw.txt --paras 34-52 --out chapter_sec.txt
node scripts/inkwash_cli.mjs rewrite chapter.txt --fidelity-mode reconstruct --lora2-gate-mode audit_only --out chapter_rw.txt

# 5. 本地保真核对 + 可选一键复检（改后必跑；支持 --prev-scan-json 抓绿段退化）
node scripts/inkwash_cli.mjs audit --orig chapter.txt --new chapter_rw.txt --rescan --attempt 1

# 6. 极小硬伤原地精准替换（不设死字数限制，其余字符字节级不动；传 --orig 开启回贴软提醒）
node scripts/inkwash_cli.mjs replace-snippets chapter_rw.txt \
  --edits '[{"paragraph":33,"oldText":"他也不想要命了","newText":"他不想死"}]' \
  --orig chapter.txt --out chapter_fixed.txt

# 7. 定点局部精修 / 助手修对 1–3 段事实后锁真洗味（三探针守卫，未推进返回码 4 拒绝假成功）
node scripts/inkwash_cli.mjs patch chapter_fixed.txt --paras 9-11 --lock-facts --out chapter_washed.txt
# 或显式指定参考真值文件：
node scripts/inkwash_cli.mjs patch chapter_fixed.txt --paras 9-11 --source-ref chapter_fact_ok.txt --out chapter_washed.txt

# 8. 按需读取编号段落/关键词/长章目录 & 绿段退化一键复原
node scripts/inkwash_cli.mjs inspect chapter_rw.txt --paras 30-40
node scripts/inkwash_cli.mjs inspect chapter_rw.txt --query "旧气象站" --context 1
node scripts/inkwash_cli.mjs revert-paras chapter_edited.txt --from chapter_rw.txt --paras 12,18 --out chapter_reverted.txt
```

### 覆盖策略的最小开关（可选）

- 切模式：`--mode engine-auto | llm-first | llm-only`（或在配置文件设置 `"inkwash_mode"`）
- 切档位：`--target balanced | all-green | relaxed | off`（或在配置文件设置 `"target_level"`）
- 切保真策略（`rewrite`）：`--fidelity-mode preserve | reconstruct`（默认 `preserve`，坏稿大删/重构用 `reconstruct`）；`--lora2-gate-mode soft | audit_only | hard`（默认 `soft`，过滤高杜撰风险候选）
- 切通道：`--transport direct | gateway`（直接请求推理服务或 `/v1/*` 兼容接口，或走 `Inkwash` 网关 `/api/inkwash/*`；两种模式均支持通过 `INKWASH_API_KEY` / `api_key_file` 携带 `Authorization: Bearer <key>`，且遇到冷启动 `503 ENGINE_WARMING` 时会自动轮询健康状态并重试；可选设置 `INKWASH_MODEL_ID` 指定模型节点）
- 机器消费：任何命令追加 `--json` 即可输出结构化 JSON。
