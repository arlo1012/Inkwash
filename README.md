# 墨韵去味工坊 · De-AI Agent Studio

面向外网与企业级工程规范的 **AI-Agent 去 AI 味创作与 Git 级版本对比工作台**。

## 核心能力

1. **纯前端多协议 AI-Agent 对话与供应商管理**：
   - 支持 **5 种底层接口格式**：OpenAI Chat Completions、OpenAI Responses API、Anthropic Messages API、Google Gemini API（Header 传 Key 不拼入 URL）、以及无原生 Tools 降级协议；
   - 内置 **13 套供应商预设**（自定义代理 代理 `OpenAI-Compatible Proxy`、OpenAI、Anthropic、Google Gemini、DeepSeek、OpenRouter、xAI、阿里云百炼 Qwen、月之暗面 Kimi、智谱 GLM、硅基流动、Ollama 本地、自定义）；
   - **隐私与零上传保证**：用户的 LLM 供应商地址、API Key（可选仅本次标签页 `sessionStorage` 或本地 `localStorage`）与对话请求全部留在浏览器端，绝不发送至本服务后端。
2. **完整对齐 `lmev2` 去味策略闭环**：
   - 目标档位 `targetLevel`：`all-green` / `balanced` / `relaxed` / `off`；
   - 处理模式 `deaiMode`：`engine-auto` / `llm-first`（可配 `maxLlmAttempts` 1..5）/ `llm-only`；
   - 5 条确定性路由：`keep` / `llm_self_fix` / `surgical_only` / `llm_trim_then_v42` / `v42_direct`；
   - 支持「全自动闭环」与「步进审批（Human-in-the-loop）」切换，以及热力图手动勾选红段并发补刀/发给右侧 Agent 精修；
   - 浏览器本地确定性安全网：退化检测、浅抄/保真崩坏门禁、第三人称旁白漏「我」雷达、时段锚点漂移检测、专名/数字防丢失、糙词窜味与段落糊墙检测。
3. **Git 级多轮版本树（DAG）与中文精细 Diff**：
   - 每次修改自动记录不可变 Commit（含来源标签、策略快照、JEV 分数、相似度与保真告警）；
   - 支持任意节点 Checkout、Fork 新分支横向对比不同策略、任意双版本并排/行内中文字级 Diff、折叠未动绿段、单段 Hunk 一键回滚、IndexedDB 持久化与脱敏 JSON 历史包导入导出。
4. **Astryx Butter 主题 + 右侧聊天 + 移动端适配**：
   - 基于 `@astryxdesign/core`、`@astryxdesign/theme-butter`、官方 `ai-chat`（镜像为聊天在右侧，支持 `ResizeHandle` 拖拽调宽）与 `login-card` 模板；
   - 完整响应式布局：桌面三栏、平板 `Drawer` 抽屉、移动端 `100dvh` 底部安全区导航栏 + `BottomSheet` + `>= 44px` 触控目标。
5. **面向外网的企业中转网关（`apps/gateway`）**：
   - 统一代理已部署的 Upstream v1 + Inkwash-Detector v3 服务（`/api/deai/*`），服务端藏 Key、单卡 `max_containers=1` 串行队列、异步任务消化 150s `303` 重定向；
   - **Google OAuth 2.0（PKCE）+ Linux.do Connect OAuth 2.0（含 `trust_level` 门槛）**：支持 `AUTH_REQUIRED=false` 先放开、填好 OAuth 凭据置 `true` 即开启登录门禁；
   - 全套安全响应头（CSP、HSTS、X-Frame-Options、COOP、CORP、Fetch Metadata）、动态白名单 CORS 与分级限流。

## 快速启动

```bash
cp .env.example .env
# 在 .env 中填入 DEAI_API_KEY 或 DEAI_API_KEY_FILE；如需开启外网登录，填入 Google / Linux.do OAuth 凭据并将 AUTH_REQUIRED=true

pnpm install
pnpm dev
# 前端工作台：http://127.0.0.1:18380
# 中转网关：  http://127.0.0.1:18381
```

## 文档


## 质量检查命令

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```
