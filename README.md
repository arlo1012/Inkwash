# Inkwash

面向中文小说与长篇创作的 **去 AI 味诊断、局部精修与保真审计工作台**。

Inkwash 将「AI 味检测与定位」「对话式 Agent 精修」「专用去味引擎局部重写」「确定性保真校验」以及「Git 级版本对比」整合到统一的工作台中，帮助创作者在保留原稿剧情、人称、专名与文风的前提下，高效消除书面腔与 AI 套话。

---

## 核心特性

### 1. 官网入口与可配置登录门禁

- **项目首页（可开关）**：默认未登录访问根路径时展示中文官网首页，包含项目简介、双引擎工作流说明、中文字级改写 Diff 效果展示与代码仓库入口；可通过 `SHOW_LANDING_PAGE` 或管理后台开关直接进入工作台（正式环境执行检测与去味仍需登录）。
- **灵活鉴权**：支持 Google、GitHub、Linux.do OAuth 2.0 登录以及站点管理员口令登录，支持本地开发免登录模式。
- **注册开关热控**：支持通过环境变量 `ALLOW_REGISTRATION` 初始化，并在管理后台实时切换「允许新用户注册」开关；关闭后已有用户仍可正常登录，新账号注册入口将自动隐藏并由网关拦截。

### 2. 对话式 Agent 精修与多协议自定义供应商

- **多协议浏览器直连**：支持 OpenAI Chat Completions、OpenAI Responses API、Anthropic Messages API、Google Gemini API 以及无原生 Tools 降级协议；默认使用「自定义供应商」，默认输出上限为 64K（`65536` tokens），可按模型能力自由调整。
- **浏览器端零中转隐私保护**：用户在业务设置中填写的 LLM 供应商地址与 API Key 仅存储在本地浏览器（可选仅当前标签页 `sessionStorage` 或本地 `localStorage`），对话请求由浏览器直连供应商，绝不上传至本服务后端。
- **时间序步骤呈现与审批模式**：多步工具调用按真实时间顺序交替展示思考过程、回复正文与工具调用状态；支持「全自动闭环」与「步进审批（Human-in-the-loop）」随时切换。

### 3. 正文审阅、页边批注与保真审计

- **页边批注与问题气泡**：在正文右侧页边展示检测问题与自定义批注，不破坏正文排版；支持按段号勾选/拖拽连选段落、原地编辑、一键复制正文以及快捷跳转 [朱雀 AI 检测](https://matrix.tencent.com/ai-detect/) 交叉复核。
- **策略可控，只改红段不动绿段**：支持「全绿 / 均衡 / 宽松 / 仅体检」四档目标阈值，以及「引擎自动（`engine-auto`）」「助手优先（`llm-first`）」「仅助手（`llm-only`）」三种处理模式；已达标绿段默认逐字锁定。
- **确定性保真雷达**：内置人称视角防丢失、双引号配对闭合、数字/时间/专名守卫、改写退化拦截等校验规则，并在改后支持柔性子串修补与单段精准回滚。

### 4. Git 级版本树（DAG）与中文字级 Diff

- 每次手动编辑、对话精修或引擎改写均生成不可变版本提交，附带来源标签、检测指标与保真摘要。
- 支持任意两个版本的并排 / 行内中文字级 Diff、折叠未变动绿段、单段 Hunk 一键回滚、多分支横向对比与诊断仪表盘。
- 工作区文稿、对话与版本历史默认持久化在浏览器 IndexedDB，支持项目分组与本地历史包导入导出。

### 5. 额度积分、API 密钥与管理后台

- **独立清晰的个人视图**：侧栏提供「额度与签到」「积分流水」「引擎调用」「API 密钥」一级菜单，清晰追踪签到奖励、积分增减、关联调用耗时与 Token 消耗，并支持签发个人 `iw_live_...` API Key 供本地自托管工作台或 CLI 远程调用。
- **一站式管理后台**：支持多平台推理节点动态管理（API Key 服务端 AES-256-GCM 加密落库、冷启动健康锁与在线连通探测）、用户角色与积分调整、API 密钥治理、运行时系统配置热更新（首页开关、注册开关、OAuth 防锁死保护、Cloudflare Turnstile 人机校验、限流阈值）与敏感词词库治理。

### 6. 可复用 Agent Skill 与零依赖 CLI

- 仓库内置 [`skills/inkwash`](skills/inkwash/SKILL.md) 通用 Skill 与零第三方依赖 Python CLI（`skills/inkwash/scripts/inkwash_cli.py`），与 Web 工作台共享单章校验、路由策略与保真审计逻辑，便于集成到外部写作或自动化工作流中。

---

## 系统架构

```text
+-------------------------------------------------------------------+
|  Browser (apps/web)                                               |
|  - 官网首页 / 登录门禁 / 创作工作台 / Diff & 版本历史 / 管理后台      |
|  - IndexedDB 本地文稿存储                                          |
|  - 浏览器直连用户自定义 LLM 供应商（API Key 不经过本服务后端）          |
+-------------------------+-----------------------------------------+
                          | /api/* (HTTPS / Same-Origin Cookie)
                          v
+-------------------------------------------------------------------+
|  Gateway (apps/gateway)                                           |
|  - Fastify 安全网关：鉴权 / 注册开关 / 限流 / Turnstile / 敏感词     |
|  - 计费与额度账本、多节点调度队列、异步长任务轮询                     |
|  - PostgreSQL 持久化（用户、账本、调用日志、运行时配置与加密节点）     |
+-------------------------+-----------------------------------------+
                          | 可插拔外部推理接口 (HTTP JSON + Bearer Key)
                          v
+-------------------------------------------------------------------+
|  Pluggable Inference Engine (外部自托管或第三方兼容服务)              |
|  - GET  /health           服务健康与能力探测                        |
|  - POST /v1/jev/scan      章节与段落级 AI 味检测                    |
|  - POST /v1/surgical      指定段落局部去味精修                      |
|  - POST /v1/rewrite       整章去味改写                              |
+-------------------------------------------------------------------+
```

### Monorepo 目录结构

| 目录             | 说明                                                                             |
| ---------------- | -------------------------------------------------------------------------------- |
| `apps/web`       | 前端工作台（React 19 + TypeScript + Vite + Astryx + assistant-ui）               |
| `apps/gateway`   | 后端安全网关与管理接口（Fastify + TypeScript + PostgreSQL）                      |
| `packages/core`  | 共享核心库（Zod Schema、多协议 LLM 适配器、去味路由、保真校验、DAG 版本与 Diff） |
| `skills/inkwash` | 通用 Agent Skill 与零依赖 Python CLI 工具                                        |
| `deploy/`        | Docker 多阶段构建文件与 Nginx 反向代理安全头配置                                 |
| `scripts/`       | 通用静态产物发布脚本与敏感词库导入脚本                                           |

---

## 快速开始

### 环境要求

- **Docker 部署**：Docker Engine 24+ 与 Docker Compose v2
- **本地源码开发**：Node.js `>= 22.0.0`、pnpm `>= 10.0.0`、PostgreSQL 15+（可选；未配置 `DATABASE_URL` 时网关默认使用内存存储便于快速体验）

### 方式一：Docker Compose 一键启动（推荐）

1. 克隆仓库并准备环境变量：

```bash
git clone https://github.com/arlo1012/Inkwash.git
cd Inkwash
cp .env.example .env
```

2. 编辑 `.env`，按需配置以下核心项：
   - `PUBLIC_BASE_URL` 与 `ALLOWED_ORIGINS`：浏览器实际访问的站点地址；
   - `SESSION_SECRET`：生产环境必填，至少 32 位高熵随机字符串；
   - `DATABASE_URL`：PostgreSQL 连接串（若使用内置 PostgreSQL profile，指向 `postgresql://inkwash:<password>@postgres:5432/inkwash`）；
   - `INKWASH_UPSTREAM_BASE_URL` 与 `INKWASH_API_KEY`（或 `INKWASH_API_KEY_FILE`）：接入你的外部去味/检测引擎地址与密钥（也可启动后在管理后台动态添加多节点）。

3. 启动服务：

```bash
# 含内置 PostgreSQL 容器一键启动
docker compose --profile db up -d --build

# 若连接外部已有 PostgreSQL，直接启动 web + gateway
docker compose up -d --build
```

默认前端绑定在 `http://127.0.0.1:18380`（可通过 `WEB_BIND` / `WEB_PORT` 修改），建议在生产环境前置 HTTPS 反向代理（如 Nginx / Caddy / Traefik）。

检查服务状态：

```bash
curl -fsS http://127.0.0.1:18380/api/health
curl -fsS http://127.0.0.1:18380/api/capabilities
```

### 方式二：本地源码开发

```bash
cp .env.example .env
pnpm install
pnpm dev
```

默认开发端口：

- 前端工作台（Vite）：`http://127.0.0.1:18390`
- 中转网关（Fastify）：`http://127.0.0.1:18391`

如需开发容器环境，可执行 `pnpm docker:dev:up`（对应 `compose.dev.yaml`）。

---

## 自托管客户端 + 托管 API Key 接入

如果你希望 **将小说正文、版本历史与对话模型（LLM）API Key 完全留在本地**，同时复用已部署好的托管站去味与检测算力，可以采用「本地自托管 + 托管站 API Key」模式：

1. **在托管站签发个人 API Key**：
   - 登录托管站，进入左侧菜单 **「额度与记录 -> API 密钥」**，点击新建密钥（可设置名称与有效期；每个账号最多保留 5 个有效密钥，支持随时吊销）。
   - 密钥明文（`iw_live_...`）仅在创建时展示一次，服务端仅保存哈希与前缀，请妥善保管。
2. **在本地自托管工作台接入**：
   - 克隆本仓库后，在 `.env` 中填入托管站地址与个人密钥即可零改代码直接接入：
     ```bash
     INKWASH_UPSTREAM_BASE_URL=https://<your-hosted-inkwash-domain>
     INKWASH_API_KEY=iw_live_xxxxxxxxxxxxxxxx
     ```
   - 也可在本地启动后，前往管理后台 **「模型与调度」** 动态新增节点，将上游地址指向托管站并填入 `Authorization: Bearer iw_live_...` 密钥。
3. **兼容接口与权限边界**：
   - 托管站网关对外暴露与上游推理引擎完全兼容的 `/v1/*` 协议（`GET /v1/health`、`POST /v1/jev/scan`、`POST /v1/rewrite`、`POST /v1/rewrite/surgical`、`POST /v1/rewrite/surgical-batch`）以及 `/api/inkwash/*` 与只读余额查询 `GET /api/account/credits`，支持通过请求头 `X-Inkwash-Model` 或 `modelId` 参数指定模型节点。
   - 每次调用自动走托管站的敏感词校验、健康锁、积分计费与调用日志；Bearer API Key 仅限引擎推理与余额查询，**不可访问管理后台或密钥管理接口**。
4. **CLI / Agent Skill 接入**：
   - `skills/inkwash/scripts/inkwash_cli.py` 同时支持在 `gateway` 模式和 `direct` 模式下携带 `Authorization: Bearer iw_live_...` 鉴权，并自动处理冷启动唤醒等待：
     ```bash
     export INKWASH_TRANSPORT=gateway
     export INKWASH_BASE_URL=https://<your-hosted-inkwash-domain>
     export INKWASH_API_KEY=iw_live_xxxxxxxxxxxxxxxx
     python3 skills/inkwash/scripts/inkwash_cli.py scan chapter.txt
     ```

---

## 动态接入多平台推理模型与冷启动健康锁

Inkwash 网关不绑定任何特定云厂商或固定推理地址，支持在管理后台 **「模型与调度」** 中热插拔任意兼容平台（自建 GPU 服务器、无服务器弹性容器、云函数或另一套 Inkwash 网关）的推理节点：

- **节点级动态配置**：
  - 支持独立配置健康检测路径（`healthPath`，默认 `/health`）、自定义认证头与前缀（`authHeader` 默认 `Authorization`，`authScheme` 默认 `Bearer`，留空表示直接透传原始密钥）、单节点并发上限、超时时间、计费费率与部署备注（`notes`）。
  - 管理后台每条模型记录均实时展示当前健康锁状态（`已就绪` / `唤醒加锁中` / `休眠待唤醒` / `冷却退避`），并提供一键 **「探测连通」** 按钮（`POST /api/admin/models/:id/health-test`）。
- **全局单飞冷启动健康锁（默认 5 分钟热窗）**：
  - 针对按需休眠的弹性 GPU 节点，可为节点配置冷却热窗 `warmTtlSec`（默认 `300` 秒；常驻热节点设为 `0` 即可跳过冷启动锁）与失败退避时间 `healthCooldownSec`（默认 `20` 秒）。
  - 节点处于热窗内时，`/api/inkwash/health` 与 `/v1/health` 直接返回缓存就绪状态，不产生额外上游探测；当节点超过热窗休眠后，首个到达的请求会触发**全局唯一的后台健康探测**并加锁，期间其他并发检测/改写请求直接返回 `503 ENGINE_WARMING`（不预扣用户积分、不向冷启动上游堆积请求），Web 前端与 CLI 会自动轮询健康状态并在就绪后无缝重试。
  - 若上游探测失败，节点进入 `healthCooldownSec` 冷却退避并返回 `503 ENGINE_COOLDOWN`，防止故障期请求雪崩。
- **管理员防锁死保护**：
  - 在管理后台 **「系统与登录」** 修改 OAuth 或口令登录开关时，网关会自动校验当前是否至少保留一种可登录的管理员入口；若操作会导致所有管理员无法登录，将直接拒绝保存并返回明确提示。

---

## 核心环境变量说明

完整模板请参考根目录 [`.env.example`](.env.example)。部分常用配置如下：

| 变量名                        | 说明                                                                          | 默认值                                |
| ----------------------------- | ----------------------------------------------------------------------------- | ------------------------------------- |
| `DATABASE_URL`                | PostgreSQL 连接串（配置后自动建表并持久化运行时配置）                         | 空（回退内存模式）                    |
| `PUBLIC_BASE_URL`             | 浏览器访问的站点根地址（用于 OAuth 回调与 Origin 校验）                       | `http://127.0.0.1:18390`              |
| `ALLOWED_ORIGINS`             | 允许跨域/写请求的 Origin 白名单（逗号分隔）                                   | 同 `PUBLIC_BASE_URL`                  |
| `AUTH_REQUIRED`               | 是否强制登录门禁（`true` / `false`）                                          | `false`（开发）                       |
| `ALLOW_REGISTRATION`          | 是否允许新用户自助注册（可在管理后台热切换）                                  | `true`                                |
| `SHOW_LANDING_PAGE`           | 未登录访问 `/` 时是否展示官网介绍首页（关闭则直达工作台，可在管理后台热切换） | `true`                                |
| `SESSION_SECRET`              | 会话 Cookie 签名与密钥加密主密钥（生产环境建议 `>= 32` 位随机串）             | 自动生成（仅开发）                    |
| `ADMIN_USERS`                 | 初始管理员标识（逗号分隔，如 `github:123456,admin@example.com`）              | 空                                    |
| `INKWASH_UPSTREAM_BASE_URL`   | 默认外部检测/去味推理服务根地址                                               | 空                                    |
| `INKWASH_API_KEY`             | 外部推理服务 API Key（也可用 `INKWASH_API_KEY_FILE` 指定只读密钥文件）        | 空                                    |
| `INKWASH_CSP_CONNECT_SRC`     | 额外允许浏览器直连的自建 LLM 供应商 Origin（空格分隔，用于 Nginx CSP）        | 空                                    |
| `VITE_GITHUB_URL`             | 官网首页展示的 Git 仓库链接                                                   | `https://github.com/arlo1012/Inkwash` |
| `GOOGLE_CLIENT_ID` / `SECRET` | Google OAuth 2.0 凭据（同样支持 `GITHUB_*`、`LINUXDO_*`）                     | 空                                    |

> **安全提示**：切勿将包含真实密钥的 `.env` 文件提交到版本库；生产环境请务必设置强随机 `SESSION_SECRET` 并通过 HTTPS 对外提供服务。

---

## 常用开发与校验命令

```bash
# 全量类型检查
pnpm typecheck

# 代码规范与格式检查
pnpm lint
pnpm format:check

# 运行全部单元测试（Core + Gateway + Web + Python CLI）
pnpm test

# 构建全部产物
pnpm build
```

### 可选工具脚本

- **导入开源中文敏感词库到数据库**（使用固定 Commit SHA 与哈希校验）：
  ```bash
  node --use-env-proxy scripts/import-sensitive-words.mjs --target prod
  ```
- **原子发布前端静态产物到指定目录**：
  ```bash
  INKWASH_WEB_DEPLOY_DIR=/var/www/inkwash scripts/deploy-web.sh
  ```

---

## 开源与贡献

欢迎提交 Issue 与 Pull Request 改进工作台体验、扩展协议适配或完善文档。在提交代码前，请先确保本地通过 `pnpm typecheck`、`pnpm lint` 与 `pnpm test`，并确认改动中不包含任何密钥、个人路径或私有环境配置。

- 仓库地址：`https://github.com/arlo1012/Inkwash`
- 许可证：请根据项目最终发布计划在仓库根目录补充对应 `LICENSE` 文件。
