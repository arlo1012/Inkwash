# Inkwash

面向中文创作的 **文本去异精修与 Git 级版本对比工作台**。

## 核心能力

1. **纯前端多协议 AI-Agent 对话与供应商管理**：
   - 支持 **5 种底层接口格式**：OpenAI Chat Completions、OpenAI Responses API、Anthropic Messages API、Google Gemini API（Header 传 Key 不拼入 URL）、以及无原生 Tools 降级协议；
   - 内置 **13 套供应商预设**（自定义代理 代理 `OpenAI-Compatible Proxy`、OpenAI、Anthropic、Google Gemini、DeepSeek、OpenRouter、xAI、阿里云百炼 Qwen、月之暗面 Kimi、智谱 GLM、硅基流动、Ollama 本地、自定义）；
   - **隐私与零上传保证**：用户的 LLM 供应商地址、API Key（可选仅本次标签页 `sessionStorage` 或本地 `localStorage`）与对话请求全部留在浏览器端，绝不发送至本服务后端。
2. **完整对齐去味策略闭环与可复用 Agent Skill**：
   - 目标档位 `targetLevel`：`all-green` / `balanced` / `relaxed` / `off`；
   - 处理模式 `inkwashMode`：默认 `llm-first`（优先对话助手自改、超限兜底调引擎，可配 `maxLlmAttempts` 1..5），支持随时切换为 `engine-auto` / `llm-only`；
   - 5 条确定性路由：`keep` / `llm_self_fix` / `surgical_only` / `llm_trim_then_engine` / `engine_direct`；
   - 支持「全自动闭环」与「步进审批（Human-in-the-loop）」切换，以及热力图手动勾选红段并发补刀/发给右侧 Agent 精修；
   - 浏览器与本地 CLI 共享确定性保真雷达：退化检测、浅抄/保真崩坏门禁、第一人称视角防丢失、第三人称旁白漏「我」雷达（排除复合词误报）、双引号状态机闭合校验、停顿口癖激增预警、时段/空间方位漂移检测、专名/数字防丢失、糙词窜味与段落糊墙检测；
   - 内置 [`skills/inkwash`](skills/inkwash/SKILL.md) 通用 Agent Skill 与零依赖 Python CLI（单次严格单章、配置驱动、动态识别后端版本），可供外部写作/Agent 引擎直接复用。
3. **Git 级多轮版本树（DAG）与中文精细 Diff**：
   - 每次修改自动记录不可变 Commit（含来源标签、策略快照、JEV 分数、相似度与保真告警）；
   - 支持任意节点 Checkout、Fork 新分支横向对比不同策略、任意双版本并排/行内中文字级 Diff、折叠未动绿段、单段 Hunk 一键回滚、IndexedDB 持久化与脱敏 JSON 历史包导入导出。
4. **Astryx Butter 主题 + 右侧聊天 + 移动端适配**：
   - 基于 `@astryxdesign/core`、`@astryxdesign/theme-butter`、官方 `ai-chat`（镜像为聊天在右侧，支持 `ResizeHandle` 拖拽调宽）与 `login-card` 模板；
   - 完整响应式布局：桌面三栏、平板 `Drawer` 抽屉、移动端 `100dvh` 底部安全区导航栏 + `BottomSheet` + `>= 44px` 触控目标。
5. **面向外网的企业中转网关（`apps/gateway`）**：
   - 统一代理远端推理与检测服务（`/api/inkwash/*`，通过 `/health` 动态探测服务与模型版本），服务端藏 Key、单卡 `max_containers=1` 串行队列、异步任务消化长耗时 `303` 重定向；
   - **Google OAuth 2.0（PKCE）+ Linux.do Connect OAuth 2.0（含 `trust_level` 门槛）**：支持 `AUTH_REQUIRED=false` 先放开、填好 OAuth 凭据置 `true` 即开启登录门禁；
   - 全套安全响应头（CSP、HSTS、X-Frame-Options、COOP、CORP、Fetch Metadata）、动态白名单 CORS 与分级限流。

## 快速启动

```bash
cp .env.example .env
# 使用检测或去味时，填写 INKWASH_UPSTREAM_BASE_URL，并配置 INKWASH_API_KEY 或 INKWASH_API_KEY_FILE

pnpm install
pnpm dev
# 前端工作台：http://127.0.0.1:18380
# 中转网关：  http://127.0.0.1:18381
```


开发网关随 `pnpm dev` 读取共享库源码。需要向局域网提供已构建的版本时，先执行 `pnpm build`，再用 `pnpm start:lan` 同时运行网关与 Web 预览。

### Compose 部署

1. 在 `.env` 设置 `PUBLIC_BASE_URL` 为浏览器实际访问的站点根地址。使用登录门禁时填写 OAuth 凭据、至少 32 个字符的随机 `SESSION_SECRET`，并设 `AUTH_REQUIRED=true`。生产环境要公开匿名使用时，显式设置 `AUTH_REQUIRED=false` 与 `ALLOW_ANONYMOUS=true`。
2. 填写自己的 `INKWASH_UPSTREAM_BASE_URL`。密钥可通过 `INKWASH_API_KEY` 提供，或在 `INKWASH_API_KEY_FILE` 填写宿主机普通文件的绝对路径。Compose 将该文件只读挂载到网关的 `/run/secrets/inkwash_api_key`。文件权限需要允许容器内的 `node` 用户读取，推荐单独授予该用户读权限。使用内联密钥时将文件路径留空。
3. 执行 `docker compose up -d --build`。默认 Web 端口绑定在 `127.0.0.1:18380`（容器内非特权 Nginx 监听 `8080`），可用 `WEB_BIND` 与 `WEB_PORT` 更改。网关只在回环和 Compose 网络内提供服务。请求 `/api/health` 检查本地进程，请求 `/api/capabilities` 查看鉴权和上游配置状态。

Nginx 根据实际连接地址重建转发头。Compose 为 Web 容器保留固定地址，网关只信任该地址。如果默认网段与已有网络冲突，成对设置 `INKWASH_PROXY_SUBNET` 和其中的 `INKWASH_PROXY_IP`。宿主机直连模式的 `TRUST_PROXY` 默认为 false。若前面还有独立的 TLS 入口，按其固定来源配置 Nginx real-IP 信任链，并在 TLS 入口设置页面的 HSTS。网关对 HTTPS 站点响应的 HSTS 有效期由 `HSTS_MAX_AGE_SEC` 指定，0 表示关闭。

浏览器直连额外的局域网供应商时，可在 `INKWASH_CSP_CONNECT_SRC` 中填写可信 Origin，以空格分隔。Web 容器启动时将其加入 Nginx 的 `connect-src`。HTTPS 页面宜使用 HTTPS 供应商端点，浏览器仍会执行混合内容检查。

每个网关进程独立维护任务与预算。`INKWASH_MAX_CONCURRENCY` 和 `INKWASH_MAX_QUEUE_DEPTH` 控制全局运行数与等待位，`INKWASH_ACTOR_MAX_CONCURRENT` 和 `INKWASH_ACTOR_MAX_QUEUED` 控制单个用户或匿名会话的运行数与等待位。`INKWASH_GLOBAL_REQUESTS_PER_MINUTE` 限制每分钟启动的上游请求数，远端预热也受调度约束。默认全局只执行一项上游工作。扫描、精修、整章改写分别使用 `INKWASH_SCAN_TIMEOUT_MS`、`INKWASH_SURGICAL_TIMEOUT_MS`、`INKWASH_REWRITE_TIMEOUT_MS`。

改写任务、客户端操作编号和待完成的 OAuth 登录事务都保存在进程内。已完成任务可在 30 分钟内按原编号查询。网关重启后，已有任务和幂等记录无法恢复，登录中的用户需要重新发起授权。

登录会话使用签名 Cookie，默认有效期为 7 天，可用 `SESSION_TTL_SEC` 调整。退出会清除本浏览器的工作台会话。已复制到别处的 Cookie 仍可使用到过期，当前没有按设备吊销会话的机制。轮换 `SESSION_SECRET` 会使旧签名的所有会话失效。

## 前端结构约定

- 界面组件优先用 Astryx（侧栏 `SideNavItem`、文件树 `TreeList`、历史 `Table`、标签栏 `TabList`、工具栏 `Toolbar`、确认框 `useImperativeAlertDialog` 等）；正文画布、页边批注、浮动条等需要精确排版的部分自定义。
- 样式就近放置：组件专用样式在同目录 `Component.css`，同目录多组件共用在 `<目录名>.css`，跨功能共享的只留 `src/styles/global.css`；Tailwind 仅用于 assistant-ui（`src/styles/tailwind.css`）。
- 大文稿性能：正文段落为 memo 组件，侧栏 / 对话面板 / 阅读设置通过 `useStableCallbacks` + memo 避免随编辑器重渲染；输入框草稿不进页面状态。

## 正文审阅操作

- **布局**：AI 问题与批注只在正文右侧页边显示（Word 式），右侧栏只放 AI 助手；正文本身不插入任何操作控件，高度不会跳动。
- **页边**：空间够时显示完整气泡，与段落对齐、重叠自动错开；不够时（右栏展开的窄屏、手机）换成小标记，点击后在段落下方弹出卡片。可在「Aa」→ 页边批注里固定为「完整气泡 / 简洁标记」。悬停气泡会高亮对应段落，反之亦然。
- **审阅条**（正文上方）：检测结论、筛选（全部 / AI / 批注 / 已解决）、「选中问题段」、上一处 / 下一处（Alt+↑ / Alt+↓）；原段落已删除的批注收在「失效批注」里。
- **选段**：左侧段号单击勾选、按住拖动连选、Shift+单击扩展；Ctrl/⌘+单击正文切换；气泡左上角的圆点悬停变为勾选框，可把该条的段落加入选区；底部悬浮条可批注 / 编辑 / 问助手 / 引擎精修，「选择」菜单可全选 / 反选。Esc 依次关闭工具条、批注框、选区、当前气泡。
- **选中文字**：鼠标划选正文后弹出工具条，可「选中段落 / 批注（自动引用原文）/ 问助手 / 复制」。
- **编辑**：双击段落原地修改（Ctrl+S 保存、Esc 取消）；选中连续多段后点「编辑」可一起改；「全文编辑」用于大段重排。
- **批注**：保存在文档上，跨版本自动重新定位；点开气泡可让助手按批注修改、标记解决、编辑、删除。
- **阅读设置**：顶栏「Aa」调整字体、字号、行距、段距、首行缩进、版心宽度、背景（素纸/纯白/护眼/羊皮/夜间）、段号、AI 热区高亮与页边批注模式。
- **AI 助手**：使用 assistant-ui 官方组件（shadcn 注册表 `@assistant-ui/thread`、`thread-list`、`model-selector`、`markdown-text`、`reasoning`、`tool-fallback`，代码在 `apps/web/src/components/assistant-ui/` 与 `components/ui/`），由 `useExternalStoreRuntime` 接到本项目的工作台状态与助手循环。对话框内的模型选择器同时控制推理强度：OpenAI 系协议写 `reasoningEffort`，Claude / Gemini 写思考预算（2k/8k/16k，Claude 会同时把最大输出调到预算 + 4096）。支持重新生成、编辑后重发（截断其后的对话再运行）。每个文稿可有多段**历史对话**（右栏顶部「新对话」「历史对话」，支持搜索、切换、重命名、删除），保存在 IndexedDB `sessions` 记录的 `book` 字段与隐藏工作区 `chat.json`，旧的单段记录自动迁移为第一段对话。单轮自动步数默认**不限**（由助手决定何时结束，可随时停止），可在「业务设置 → 去味策略」开启上限。
- **Tailwind 隔离**：Tailwind v4 只服务于上述组件（`src/styles/tailwind.css`）。所有工具类与主题变量带 `tw` 前缀（`tw:flex`、`--tw-*`），不加载 preflight（Astryx 的 `@layer reset` 已等效），shadcn 语义色映射到 Astryx token，深色模式跟随 `data-astryx-scheme`。`components.json` 已配置前缀，后续用 `npx shadcn@4.23.1 add @assistant-ui/<name>` 添加组件会自动加前缀；这些目录视为第三方代码，已排除在 ESLint / Prettier 之外。本地改动（中文文案、`FooterExtra` / `AssistantMessageFooter` 插槽、去掉附件与归档入口）需要在重新拉取组件时保留。
- **修改后自动复检**：「业务设置 → 去味策略 → 修改后自动复检」可分别控制手动编辑保存后、正文中发起的引擎精修后是否自动重新检测（默认开启）。
- **项目分组**：侧栏「我的项目」右侧可新建分组；项目菜单「分组」里移入/移出，分组菜单可重命名、排序、删除（删除分组不删项目）。分组只保存在本浏览器偏好中。
- 从正文「问助手」会附带所选段落并限定只能修改这些段落；步进模式下审批卡展示每段改前 / 改后全文。右栏收起后可从顶栏「AI 助手」重新打开。

## 文档


## 质量检查命令

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```
