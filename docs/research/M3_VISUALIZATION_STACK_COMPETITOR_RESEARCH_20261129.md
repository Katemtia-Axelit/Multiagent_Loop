# M3 可视化前端 · 技术选型与参考实现调研

> 建立：2026-11-29 · Owner: Plan 会话 · 状态：**调研轮交付（研究结论，不授权开工）**
> 配套计划：`docs/architecture/PLAN_M3_VISUALIZATION_20261129.md`
> 证据纪律：沿用 `docs/research/ROUNDTABLE_CARRIER_RESEARCH_20261129.md` §0 的标准。
> 访问日期：全部 GitHub / 源码取证均在 **2026-11-29** 完成。

---

## 0. 效力边界（本轮能证伪什么 / 不能证实什么）

### 0.1 本轮做了什么、没做什么

| 项 | 状态 | 说明 |
|---|---|---|
| 读本仓库源码与配置 | ✅ 已做 | `src/viz/*`、`src/core/health-semantics.js`、`src/collect/health-report.js`、`src/watchers/health-probe-*`、`package.json`、`.github/workflows/ci.yml`、`tools/ci/*` |
| 只读复算真实 `DATA_ROOT` | ✅ 已做 | `C:\Users\wn\.cursor\controller-loop`；只读，未创建任何文件或目录 |
| 拉取竞品仓库元数据（许可证 / 活跃度 / 星标） | ✅ 已做 | `gh api repos/<owner>/<repo>` |
| 竞品**源码级 / 配置级**核实 | ✅ 已做（部分候选） | 见 §3 每行的「核实深度」列 |
| 竞品**实际安装与运行** | ❌ 未做 | 本轮不安装任何依赖、不启动任何服务（C5） |
| 竞品**性能基准 / 体积实测** | ❌ 未做 | 需要安装与运行，超出本轮授权 |
| 本仓库 GUI 形态原型 | ❌ 未做 | D1：本轮不写任何实现代码 |

### 0.2 本报告能**证伪**什么

本报告可以**否证**下列命题（每条都可由静态证据判定）：

1. 「某个候选是纯前端零依赖的」——可由其 `package.json` / `Cargo.toml` / `go.mod` 的依赖树证伪。
2. 「某个候选不需要常驻服务」——可由其 `docker-compose.yml` / 服务注册代码证伪。
3. 「某个候选可以只读消费本项目的 JSON」——可由其数据入口（OTLP receiver / scrape target / SQLite schema / API 路由）证伪。
4. 「某个候选的许可证允许本项目采用」——可由其 `LICENSE` 原文证伪（尤其是 ELv2 / AGPL / GPL 的条款）。
5. 「某个候选与本项目的硬约束不冲突」——可由 `AGENTS.md` §0 分层、§2 路径规范、`tools/ci/*` 的实际判定逻辑证伪。

### 0.3 本报告**不能**证实什么

本报告**不能**、也**没有**证明下列命题：

1. **不能证明任何候选在本机可用**——未安装、未运行、无一次真实渲染。
2. **不能证明任何候选的性能足够**——无基准数据。文中所有体积/速度描述均为**上游声明**，已逐条标注来源。
3. **不能证明竞品能表达本项目的八态语义**——`TRANSPORT_UNREACHABLE` 与 `PROCESS_EXITED` 的区分、以及「通道不可达永不复位」这一纪律，在所调研的候选中**均无对应概念**（这是 §6 的核心结论，不是猜测）。
4. **不能替代用户对最终选型的裁决**（D13）。本报告只给证据矩阵与推荐，最终选型是 §8 的待裁决项。

> **一句话声明**：本报告不主张「某个竞品应该被引入本仓库」。本报告主张的是：**在零依赖 + 无新增常驻进程 + 只读消费 JSON 三条硬约束下，可选面被压缩到哪几个形态，各自的代价是什么，以及在什么条件下应当改选**。

### 0.4 结论的使用方式

1. §6 推荐 → 供用户决定「M3 用什么形态做前端外壳」。
2. §5 接入代价清单 → 供用户决定「这个代价是否可接受」。
3. §7 切换条件 → 供用户决定「什么情况下推翻本次推荐」。
4. §8 → 供用户决定「还需要补哪些证据才能定论」。

---

## 1. 调研方法与检索口径

### 1.1 类别覆盖（D15 强制三门禁）

| 类别 | 含义 | 本轮候选数 |
|---|---|---|
| **A. Agent 编排可观测** | 为 LLM/Agent 调用链提供 trace / 评分 / 会话可视化的平台 | 5（Langfuse、Phoenix、OpenLIT、Helicone、Opik） |
| **B. 运维健康仪表盘** | 面向主机/服务健康度与告警的通用监控栈 | 5（Prometheus + Grafana、Netdata、Uptime Kuma、SigNoz、Datadog/New Relic〔闭源商用，仅元数据〕） |
| **C. 本地优先 / 离线桌面式监控** | 可在本机离线运行、无外部云依赖的轻量监控 | 3（Uptime Kuma 自托管形态、Beszel、Glances） |
| **D. 本项目自建形态（原始候选）** | 直接实现 GUI 外壳的可行技术栈 | 5（纯静态 HTML/JS、Node 内置 `node:http` + 无框架、Electron、Tauri、Flutter） |

### 1.2 核实门禁

每个候选按同一组 **9 个维度**评估（§3 表头），缺项视为未评估：

1. 许可证（OSI 开源 / 源可用 / 闭源商用）
2. 最后提交与发布活跃度
3. 技术栈与形态（Web / 桌面 / CLI）
4. 是否需要常驻服务
5. 是否需要外部凭据或数据库
6. 能否嵌入或被嵌入
7. 对「只读消费 JSON」的适配度
8. **能力支持的源码级 / 配置级核实证据**（本项目既有纪律：不得只凭 README）
9. 与本项目硬约束的冲突点

### 1.3 检索与核实口径

| 动作 | 实际调用 |
|---|---|
| 元数据 | `gh api repos/<owner>/<repo> --jq 'full_name, license.spdx_id, pushed_at, archived, stargazers_count'` |
| 许可证原文 | `gh api repos/<owner>/<repo>/contents/LICENSE -H "Accept: application/vnd.github.raw"` |
| 依赖树 | `gh api repos/<owner>/<repo>/contents/{package.json\|Cargo.toml\|go.mod\|pyproject.toml} -H "Accept: application/vnd.github.raw"` |
| 部署形态 | `gh api repos/<owner>/<repo>/contents/docker-compose.yml -H "Accept: application/vnd.github.raw"` |
| 源码结构 | `gh api repos/<owner>/<repo>/contents/<dir> --jq '.[].name'` |
| 能力核实 | 命中具体文件后读取原文（见 §3「核实深度」列的 `文件:行`） |
| 本仓库事实 | `src/` 源码读取、`DATA_ROOT` 只读统计、`npm test`、`node --test` |

### 1.4 时效门禁

- 距今 **> 18 个月**（即 2025-05 之前）的技术结论，若未标注「仍适用」，一律标 ⚠️ 过时。
- 本轮全部候选的活跃度数据取自 2026-11-29 的 `pushed_at`，均远新于该门限。
- ⚠️ 例外：Flutter 的 `releases/latest` 为 `3.19.0-0.1.pre`（2024-01-11），属**预发布标签**而非最新稳定版，不能据此判断其活跃度；改用 `repos/flutter/flutter.pushed_at = 2026-11-28` 判定（见 §3 D-5 行）。

---

## 2. 候选清单

### 2.1 类别 A · Agent 编排可观测

| 编号 | 候选 | 定位 | 选入理由 |
|---|---|---|---|
| A-1 | Langfuse | LLM trace / 评分 / 数据集 | 生态最大；**可自托管**（与「本地优先」诉求相交） |
| A-2 | Arize Phoenix | OTLP 原生 + 评测 | 唯一明确以 **OTLP** 为一等入口的 |
| A-3 | OpenLIT | OTLP collector + SDK | 有 **Go CLI**，形态上最接近「一次性 CLI」 |
| A-4 | Helicone | LLM 网关代理 | 「代理式采集」的代表；与本项目「不直连」纪律呈张力 |
| A-5 | Comet Opik | LLM 评测 + 可观测 | 活跃度高；自托管 compose 路径 |

### 2.2 类别 B · 运维健康仪表盘

| 编号 | 候选 | 定位 | 选入理由 |
|---|---|---|---|
| B-1 | Prometheus + Grafana | 拉取式监控 + 仪表盘 | 行业事实标准；用于说明「拉取式 + 常驻」的代价 |
| B-2 | Netdata | 单体 C 守护进程 | 极端「零配置常驻」路线 |
| B-3 | Uptime Kuma | 自托管可用性监控 | 社区规模大；**Node 引擎要求可实测** |
| B-4 | SigNoz | ClickHouse 基础的可观测栈 | 开源自托管 + 商业双轨 |
| B-5 | Datadog / New Relic | 闭源 SaaS | 仅取元数据；作为「云优先不可用」的对照项 |

### 2.3 类别 C · 本地优先 / 离线桌面式监控

| 编号 | 候选 | 定位 | 选入理由 |
|---|---|---|---|
| C-1 | Uptime Kuma（自托管形态） | 单容器 Web + SQLite | 与 B-3 同源，在本类别复评「只读消费」的适配度 |
| C-2 | Beszel | Go 编写的 Hub + Agent 双体 | 「agent 只读上报」的形态最接近本项目的观察者纪律 |
| C-3 | Glances | Python CLI / RESTful API | 唯一「无 Web UI 也能用」的候选；含 MCP 适配器 |

### 2.4 类别 D · 本项目自建形态（原始候选，D2 强制全覆盖）

| 编号 | 候选 | 定位 |
|---|---|---|
| D-1 | **纯静态 HTML/JS（无构建、无依赖）** | 零依赖、零常驻进程；`file://` 或一次性 CLI 导出 JSON 后打开 |
| D-2 | **Node 内置 `node:http` + 无框架** | 零外部依赖；本地回环监听 |
| D-3 | **Electron** | 成熟桌面外壳；依赖与体积大 |
| D-4 | **Tauri（Rust）** | 轻量桌面外壳；需 Rust 工具链 |
| D-5 | **Flutter** | 跨平台 UI 框架；本机无工具链 |

---

## 3. 逐候选证据表

> 「核实深度」列的取值：
> **源码级** = 读过其源码文件并引用具体行/字段；
> **配置级** = 读过其 `package.json` / `Cargo.toml` / `go.mod` / `pyproject.toml` / `docker-compose.yml` / `LICENSE`；
> **元数据** = 仅 GitHub API 的仓库元数据（`pushed_at` / `license.spdx_id` / `stars`）；
> **README** = 仅上游文档描述（**本报告不以此作为唯一证据**）。

### 3.1 类别 A · Agent 编排可观测

| 候选 | 许可证 | 活跃度（2026-11-29） | 形态 | 常驻服务 | 外部凭据/DB | 可嵌入性 | 只读消费 JSON 适配度 | 核实深度（证据） |
|---|---|---|---|---|---|---|---|---|
| **A-1 Langfuse** | **MIT（core）/ EE（`ee/` 目录）** — 原文：`Copyright (c) 2023-2026 ClickHouse, Inc.` + `Content outside of the above mentioned directories ... is available under the "MIT Expat" license`；`ee/` 另受 `ee/LICENSE` 约束 | `pushed_at=2026-11-29T13:10:59Z`；★37,970 | Web（Next.js）+ worker | **是，且重**：compose 含 `langfuse-web` / `langfuse-worker` / `langfuse-ai-gateway` / `clickhouse` / `minio` / `redis` / `postgres` 共 7 个服务 | **是**：Postgres + ClickHouse + Redis + MinIO + 认证 | 不可嵌入本仓库 Node 进程；只能作为**独立服务**被前端读取 | **低**：其数据入口是 OTLP/tracer SDK，**不读外部 JSON 文件** | 配置级（`docker-compose.yml` 服务清单逐条列出）、配置级（`LICENSE` 原文）、元数据 |
| **A-2 Arize Phoenix** | **ELv2（源可用，非 OSI 开源）** — 原文首行 `Elastic License 2.0 (ELv2)`，且含限制条款 `You may not provide the software to third parties as a hosted or managed service` | `pushed_at=2026-11-29T12:09:13Z`；★12,476 | Web（Starlette）+ Python 客户端 | **是**（FastAPI 服务） | **是**：内建 SQLite 存储 + 依赖 `arize-phoenix-sqlean` 等 5 个 `arize-phoenix-*` 包；`requires-python = ">=3.11, <3.16"` | 不可嵌入 Node；只能作为独立服务 | **低**：入口是 OTLP，**不消费外部 JSON 事实源** | 配置级（`pyproject.toml`：`license = {text="Elastic-2.0"}` + 依赖清单）、配置级（`LICENSE` 原文）、元数据 |
| **A-3 OpenLIT** | **Apache-2.0** — 原文首行 `Apache License Version 2.0, January 2004` | `pushed_at=2026-11-28T19:34:35Z`；★3,110 | CLI（Go）+ SDK（Go/Python/TS）+ Docker | 采集端可 CLI 一次性运行；存储端需容器 | 存储端需容器；无外部 SaaS 强制 | 可嵌入 CLI 流程；**但采集协议是 OTLP，不是文件** | **低-中**：源码层确认 exporter 走 OTLP —— `sdk/python/src/openlit/otel/tracing.py` 内 `os.environ["OTEL_EXPORTER_OTLP_ENDPOINT"] = otlp_endpoint` 与 `OTEL_EXPORTER_OTLP_HEADERS`；**没有任何读本地 JSON 事实源的代码路径** | 源码级（`otel/tracing.py` 的 OTLP endpoint/headers 赋值）、配置级（`LICENSE`、`sdk/python/src/openlit/` 目录树）、元数据 |
| **A-4 Helicone** | **Apache-2.0** | `pushed_at=2026-11-26T03:35:40Z`；★6,297 | Web（Next.js）+ 网关代理 | **是**（网关 + `clickhouse` 目录 + `docker`） | **是**：ClickHouse + DB | 不可嵌入本仓库；且**要求在调用链中间插入代理** | **低**：采集方式是**代理拦截请求**，与本项目「GUI 只读消费 JSON」的形态正交 | 配置级（仓库根含 `clickhouse/`、`docker/`、`web/` 三个目录）、元数据 |
| **A-5 Comet Opik** | **Apache-2.0** | `pushed_at=2026-11-29T06:19:15Z`；★23,526 | Web（`opik-frontend`）+ 后端（`opik-backend` / `opik-python-backend` / `opik-guardrails-backend` / `opik-sandbox-executor-python`） | **是**（至少 5 个应用容器） | **是**（后端存储） | 不可嵌入 | **低**：入口为 SDK/OTLP | 配置级（`apps/` 目录树逐条列出）、元数据 |

### 3.2 类别 B · 运维健康仪表盘

| 候选 | 许可证 | 活跃度（2026-11-29） | 形态 | 常驻服务 | 外部凭据/DB | 可嵌入性 | 只读消费 JSON 适配度 | 核实深度（证据） |
|---|---|---|---|---|---|---|---|---|
| **B-1 Prometheus + Grafana** | Prometheus **Apache-2.0**；Grafana **AGPL-3.0**（原文首行 `GNU AFFERO GENERAL PUBLIC LICENSE Version 3`） | Prometheus `pushed_at=2026-11-29T12:44:56Z`（★68,022）；Grafana `pushed_at=2026-11-29T13:11:42Z`（★78,314） | Web + 两个独立守护进程 | **是，且各需一个**：Prometheus 拉取端 + Grafana 服务端 | Grafana 需自己的 DB | 不可嵌入 | **低**：Prometheus 的数据模型是 **时间序列 + 标签**，事实源必须是可被抓取的 **exposition 格式**；本项目的 JSON 文件**不能**直接被抓取。配置级证据：`documentation/examples/prometheus.yml` 的 `scrape_configs:` / `job_name:` / `static_configs:` / `targets:` 段 | 配置级（`prometheus.yml` 原文）、配置级（`LICENSE` 原文 ×2）、元数据 |
| **B-2 Netdata** | **GPL-3.0**（copyleft） | `pushed_at=2026-11-29T09:11:03Z`；★81,689 | C 守护进程 + 内嵌 Web | **是**，单个重守护进程（`src/daemon`） | 自带数据库（`src/database`） | 不可嵌入 | **低**：其采集插件体系（`src/collectors`）面向主机指标，不消费任意 JSON 事实源 | 配置级（`src/` 目录树含 `daemon`/`database`/`collectors`/`plugins.d`）、元数据 |
| **B-3 Uptime Kuma** | **MIT**（`package.json` 中 `"license": "MIT"`） | `pushed_at=2026-11-29T10:48:06Z`；★95,023 | Web（Node + Vite 前端） | **是**（server 常驻） | **是**：SQLite（`better-sqlite3: "~12.11.1"`） | 不可嵌入 Node 进程（自带 server 子系统） | **低**：其 `server/` 下的 `database.js`、`jobs.js`、`model/` 是它自己的监控模型，**不读外部 JSON 事实源** | 配置级（`package.json`：`"version": "3.0.0-beta.3"`、`"license": "MIT"`、`"better-sqlite3": "~12.11.1"`）、源码级（`server/` 目录树含 `database.js`/`jobs.js`/`model`/`monitor-conditions`）、元数据 |
| **B-4 SigNoz** | **NOASSERTION**（GitHub 无法自动判定；仓库根未见标准 `LICENSE` 文件命中） | `pushed_at=2026-11-28T06:44:09Z`；★32,755 | Web + 自托管栈 | **是** | **是**（ClickHouse） | 不可嵌入 | **低** | 元数据 + 仓库根目录清单（未命中标准 `LICENSE` 文件） |
| **B-5 Datadog / New Relic** | **闭源商业 SaaS** | 不适用（闭源，无仓库可查） | 云端 SaaS | **是**（云端） | **是**（必须注册账号 + API key） | 不可嵌入 | **不可**：数据在第三方云端 | 元数据（本轮未拉取，因其为闭源 SaaS，无公开仓库可做源码级核实） |

### 3.3 类别 C · 本地优先 / 离线桌面式监控

| 候选 | 许可证 | 活跃度（2026-11-29） | 形态 | 常驻服务 | 外部凭据/DB | 可嵌入性 | 只读消费 JSON 适配度 | 核实深度（证据） |
|---|---|---|---|---|---|---|---|---|
| **C-1 Uptime Kuma（自托管形态）** | 同 B-3 = **MIT** | 同 B-3 | 单容器 Web | **是** | SQLite | 否 | **低**（同 B-3） | 配置级 + 源码级（同 B-3） |
| **C-2 Beszel** | **MIT**（仓库根 `LICENSE`；`readme.md` 徽章亦标 MIT） | `pushed_at=2026-11-29T02:11:27Z`；★27,712 | Go，**Hub + Agent 双体** | **是**（Hub） | **是**：`go.mod` 依赖 `github.com/ganigeorgiev/pocketbase/pocketbase v0.42.2` | 否（Go 二进制） | **低**：Agent 侧采集主机指标，不读任意 JSON 事实源 | 配置级（`go.mod`：`module github.com/henrygd/beszel`、`go 1.27.3`、依赖清单含 pocketbase/shirou-gopsutil）、配置级（`LICENSE`、`readme.md` 首段「Beszel consists of two main components: The hub and The agent」）、元数据 |
| **C-3 Glances** | **LGPL-3.0**（`COPYING` 原文首行 `GNU LESSER GENERAL PUBLIC LICENSE Version 3, 29 June 2007`） | `pushed_at=2026-11-29T13:36:36Z`；★34,019 | Python CLI / RESTful API / curses | 可无常驻（CLI 一次性） | 否（无强制 DB） | 可作为**一次性 CLI** 被本仓库调用 | **中**：其输出模式（`glances/outputs/` 下 `stdout.py` / `restful_doc.py` / `static/`）是**结构化快照**，形态上接近「只读 JSON」；但其字段是**主机指标**，与本项目的八态/任务状态**语义不同** | 配置级（`COPYING` 原文）、源码级（`glances/outputs/` 目录树逐条列出，含 `static/` 内自带 `package.json` + `webpack.config.js` → 其 Web UI 实际是**有构建步骤的**）、元数据 |

### 3.4 类别 D · 本项目自建形态

| 候选 | 许可证 | 活跃度（2026-11-29） | 形态 | 常驻服务 | 外部凭据/DB | 可嵌入性 | 只读消费 JSON 适配度 | 核实深度（证据） |
|---|---|---|---|---|---|---|---|---|
| **D-1 纯静态 HTML/JS** | 本项目自有代码 | 本仓库零依赖现状即此形态 | 浏览器打开的静态页 | **否** | 否 | 天然只读 | **高**：直接消费 V1 产出的 JSON | 源码级（本仓库现状：`package.json` 无 `dependencies` / `devDependencies`；`src/viz/overview-cli.js:30-31` 输出 JSON 后 `process.stdout.write`） |
| **D-2 Node 内置 `node:http` + 无框架** | 本项目自有代码 | 同上 | 本地回环 HTTP | **是**（一次性短驻或常驻） | 否 | 仓库内可直接 `require('node:http')` | **高**：同 D-1 | 源码级（本仓库 `src/relay/visible-tab-relay.js:4` 已 `require('http')`、`:272` `http.createServer(...)` —— 证明该模式在本仓库已有先例；`src/relay/visible-tab-status.js:2`、`src/transport/cursor-cdp-readonly.js:4` 同） |
| **D-3 Electron** | **MIT**（`package.json` 内 `"license": "MIT"`） | 最新发布 `v45.5.0`（`published_at=2026-11-24T20:33:46Z`）；`pushed_at=2026-11-29T13:31:56Z`；★124,192 | 桌面应用 | **否**（GUI 自身即进程） | 否 | 需引入 npm 依赖树 | **中**：Electron 主进程可 `fs` 读 JSON，但主进程**同时**具备 `child_process` 能力 → 「不直连进程」只能靠**约定**保证 | 配置级（`package.json`：`"version": "0.0.0-development"`、`"license": "MIT"`）、元数据（`releases/latest` = `v45.5.0`） |
| **D-4 Tauri** | **Apache-2.0** | 最新发布 `tauri-v2.13.0`（`published_at=2026-11-28T13:31:09Z`）；`pushed_at=2026-11-28T16:11:42Z`；★113,256 | 桌面应用（Rust 后端 + Web 前端） | 否 | 否 | 需引入 npm 依赖树 + Rust 工具链 | **中-高**：Rust 后端**天然**无 `child_process` 直连能力，比 Electron 更贴合「不直连进程」 | 配置级（`Cargo.toml`：`version = "2.13.0"`、`rust-version = "1.92"`）、元数据（`releases` 列表） |
| **D-5 Flutter** | **BSD-3-Clause** | `pushed_at=2026-11-28T00:53:00Z`；★181,458。⚠️ `releases/latest` = `3.19.0-0.1.pre`（2024-01-11），属**预发布标签**，不足以判定活跃度，故改用 `pushed_at` | 跨平台 UI 框架 | 否（桌面应用即进程） | 否 | 需引入 Flutter SDK + Dart 工具链 | **中**：Dart 侧读 JSON 容易，但桌面端同样有进程调用能力 | 配置级（仓库 `LICENSE` → BSD-3-Clause）、元数据（`pushed_at`；`releases/latest` 已标注 ⚠️ 口径） |

---

## 4. 本项目硬约束对照矩阵

### 4.1 硬约束清单（来源：仓库实际文件）

| 编号 | 约束 | 证据指针 | 2026-11-29 裁决后状态 |
|---|---|---|---|
| **H-1** | 仓库**零依赖**：`dependencies` 与 `devDependencies` 均为 `{}`，无 lockfile | `package.json`（全文 30 行，无依赖字段值）、无 `package-lock.json` / `yarn.lock` / `pnpm-lock.yaml` | **⚠️ 已放宽**（授权项 U-R10） |
| **H-2** | CI **不装包**：`windows-latest` + Node 22，只跑 4 个 `tools/ci/*` 门禁 + `node --test "tests/unit/*.test.js"` | `.github/workflows/ci.yml:18-45`；**全文无 `npm ci` / `npm install` 步骤** | **⚠️ 已放宽**（授权项 U-R11） |
| **H-3** | 分层单向：`viz` **不** require `collect`；`watchers` **不** require `collect` | `AGENTS.md` §0；`tools/ci/check-requires.js:41` `ENGINE_LAYERS = [... 'collect', ... 'viz']`；`tools/ci/check-requires.js:258-266` 规则 4（`toIndex > fromIndex` 才违规） |
| **H-4** | 观察者不得写入被观察对象 | `AGENTS.md` §4；`src/watchers/health-probe-*.js` 只写自身观测文件（`src/watchers/health-probe-runner.js:45-50` 写 `DATA_ROOT/health/<component>.json`） |
| **H-5** | 不新建第二个常驻守护进程 | `docs/architecture/HEALTH_AND_VISUALIZATION.md` §2.3；`src/core/runtime-services.js:34-119` 的 `SERVICES` 仅 4 项（`visible-tab-relay` / `controller-activity-watchdog` / `late-handoff-reconciler` / `long-running-watch`） |
| **H-6** | GUI 只读 V1/V2 的 JSON，不直连进程、不直写状态 | `docs/architecture/HEALTH_AND_VISUALIZATION.md` §7 | **⚠️ 部分降级**：Electron 下「不直连进程」由能力边界降为约定（H-6 的「不直写状态」**不降级**） |
| **H-7** | 绝对路径禁令，`src/` 与 `scripts/` **零豁免** | `tools/ci/check-paths.js:48-59`（`ALLOW` 列表仅含 `workspace-registry.json`、`tools/{migration,ci,probes,project-scripts}`、`tests`）；`:32` `SKIP_DIRS` 含 `docs` |
| **H-8** | 产物洁净：仓库内不得出现运行时记录目录 / 浏览器 profile / scratch 区 | `tools/ci/check-artifacts.js:38-53` `RUNTIME_RECORD_DIRS`（13 项）；`:27-33` `BROWSER_PROFILE_MARKERS`；`:35-37` `SCRATCH_DIR_PATTERN` |
| **H-9** | 八态是**维度**不是等级；通道不可达永不复位 | `src/core/health-semantics.js:44-52` `ALLOWED_ACTIONS`；`:160-164` `SEVERITY_ORDER` |
| **H-10** | 计划文档不是实现授权 | `AGENTS.md` §6；`docs/PLAN_MULTIAGENT_LOOP.md` §3.4 | ✅ 仍成立 |

> **裁决后小结**：H-1、H-2 由「否决性硬约束」降级为「需单独授权的成本项」（U-R10 / U-R11）；H-6 的「不直连进程」部分降级为约定（「不直写状态」不降级）；**H-3 / H-4 / H-5 / H-7 / H-8 / H-9 / H-10 全部仍然成立且不可放宽**。

### 4.2 候选 × 硬约束矩阵

| 候选 | H-1 零依赖 | H-2 CI 不装包 | H-3 分层 | H-4 只读 | H-5 无新守护 | H-6 GUI 只读 JSON | H-7 路径 | H-8 产物洁净 | H-9 八态 |
|---|---|---|---|---|---|---|---|---|---|
| A-1 Langfuse | ✗ 7 容器 | ✗ | ✗ 独立服务 | ✗ | ✗ | ✗ OTLP 入口 | — | ✗ 需外部 DB | ✗ 无维度概念 |
| A-2 Phoenix | ✗ ELv2 + 存储 | ✗ | ✗ | ✗ | ✗ | ✗ OTLP 入口 | — | ✗ | ✗ |
| A-3 OpenLIT | ✗ | ✗ | ✗ | 部分（CLI 形态） | 部分 | ✗ OTLP exporter | — | ✗ | ✗ |
| A-4 Helicone | ✗ | ✗ | ✗ | ✗ 代理拦截 | ✗ | ✗ 需插代理 | — | ✗ | ✗ |
| A-5 Opik | ✗ ≥5 容器 | ✗ | ✗ | ✗ | ✗ | ✗ | — | ✗ | ✗ |
| B-1 Prometheus+Grafana | ✗ | ✗ | ✗ | 部分（拉取只读） | ✗ 2 个守护 | ✗ 时间序列模型 | — | ✗ | ✗ |
| B-2 Netdata | ✗ | ✗ | ✗ | 部分 | ✗ 1 个重守护 | ✗ 主机指标 | — | ✗ | ✗ |
| B-3/C-1 Uptime Kuma | ✗ + Node≥26.2.0 | ✗ | ✗ | ✗ 自有 DB | ✗ | ✗ 自有模型 | — | ✗ SQLite 落盘 | ✗ |
| B-4 SigNoz | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | — | ✗ | ✗ |
| B-5 闭源 SaaS | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ 云端 | — | ✗ | ✗ |
| C-2 Beszel | ✗ Go 二进制 | ✗ | ✗ | 部分（agent 只读） | ✗ Hub | ✗ 主机指标 | — | ✗ | ✗ |
| C-3 Glances | ✗ Python + 其 Web UI 需 webpack 构建 | ✗ | ✗ | 部分（只读快照） | ✓ 可无常驻 | 部分（结构化，但语义不同） | — | ✗ | ✗ |
| **D-1 纯静态 HTML/JS** | **✓** | **✓** | **✓** | **✓** | **✓** | **✓** | **✓** | **✓** | **✓**（前端只渲染既有八态） |
| **D-2 Node `node:http` + 无框架** | **✓** | **✓** | **✓**（放 `src/viz/`） | **✓** | **✗ 需常驻服务**（可做一次性短驻） | **✓** | **✓** | **✓** | **✓** |
| D-3 Electron | ✗ npm 依赖树 | ✗ 需加装包步骤 | ✓ | **✗**（主进程有 `child_process`） | ✓ | ✓ | ✓ | ✗ 打包产物需出仓库 | ✓ |
| D-4 Tauri | ✗ npm + Rust | ✗ 需装 Rust | ✓ | **✓**（Rust 无进程直连能力） | ✓ | ✓ | ✓ | ✗ 需 `cargo` 构建产物出仓库 | ✓ |
| D-5 Flutter | ✗ SDK + Dart | ✗ | ✓ | ✗ | ✓ | ✓ | ✓ | ✗ 产物出仓库 | ✓ |

> 单元格含义：**✓** 满足；**✗** 违反或不满足；**部分** = 有条件满足；**—** = 不适用。
> H-6 / H-9 对全部 OSS 候选均为 ✗，原因是同一个：**所调研的候选中没有任何一个实现「按维度分类的八态」或「通道不可达不得复位」**。这不是风格差异，是语义缺失。

### 4.3 关于「只读消费 JSON」的适配度判定标准

本报告使用的判定标准（可机械核对）：

1. 该候选是否**存在一条代码路径**，其输入是**外部提供的 JSON 文件**？
2. 若有，该路径是否**只读**（不写回被观察对象）？
3. 该 JSON 的字段是否与本项目的**八态枚举 + 任务状态机 + 批次账本**对得上？

判定结果：

- **D-1 / D-2**：满足 1、2；字段映射由本项目自己定义（`src/viz/overview.js` 已是现成契约）。
- **C-3 Glances**：满足 1、2（`glances/outputs/stdout.py`、`restful_doc.py` 产出结构化快照），但**不满足 3** —— 其字段是 CPU/内存/网络/容器指标，与 `HEALTH_STATES`（`src/core/health-semantics.js:19-28`）无语义对应。
- **A-1…A-5 / B-1…B-4**：**不满足 1**。它们的输入契约分别是 OTLP span/metric、Prometheus exposition、HTTP 心跳、代理请求 —— 没有一条读本地 JSON 事实源。
- **B-5**：**不满足 1**，且数据在第三方云端。

---

## 5. 接入代价清单

> 每项代价都指明：新增依赖 / CI 改造 / 新增常驻进程 / 新增写路径 / 与 `AGENTS.md` 的具体冲突条款。

### 5.1 A-1 Langfuse

| 代价项 | 内容 | 证据 |
|---|---|---|
| 新增依赖 | Docker + Compose；运行时 7 个服务 | `docker-compose.yml` 服务清单 |
| CI 改造 | 需新增 compose 起停步骤 + 健康等待；CI runner 时间显著上升 | 推导自 7 服务依赖 |
| 新增常驻进程 | **≥ 5**（web / worker / ai-gateway / clickhouse / postgres / redis / minio） | 同上 |
| 新增写路径 | ClickHouse、Postgres、MinIO、Redis 各自的持久化卷 | 同上 |
| AGENTS.md 冲突 | §0 分层（引入独立服务栈，仓库内无归属层）；§2 路径规范（服务配置引入绝对路径）；§1 目录规范（`docker-compose.yml` 无处安放） | `AGENTS.md` §0/§1/§2 |
| 额外风险 | 许可证为 MIT+EE 双轨，`ee/` 目录需单独审计；本项目无 Docker 依赖链 | `LICENSE` 原文 |

### 5.2 A-2 Arize Phoenix

| 代价项 | 内容 |
|---|---|
| 新增依赖 | Python ≥3.11 <3.16 + 5 个 `arize-phoenix-*` 包 + `arize-phoenix-sqlean` |
| CI 改造 | 需 Python 工具链步骤 |
| 新增常驻进程 | ≥1（Starlette/FastAPI） |
| 新增写路径 | SQLite |
| AGENTS.md 冲突 | 同 5.1；另外 **ELv2 限制条款**「不得作为托管服务提供」与本项目将来若自托管对外服务冲突 |
| 额外风险 | 非 OSI 开源；本项目若分发需逐条核对 `LICENSE` + `IP_NOTICE` |

### 5.3 A-3 OpenLIT

| 代价项 | 内容 |
|---|---|
| 新增依赖 | Go CLI（`cli/go.mod`）+ Python/TS SDK + 容器化存储端 |
| CI 改造 | 需 Go 工具链；本机当前**无 Go**（`go` 命令不存在） |
| 新增常驻进程 | 采集端可一次性，但存储端需容器 |
| 新增写路径 | 容器存储 |
| AGENTS.md 冲突 | §0 分层；§2 路径规范 |
| 关键不匹配 | 其 exporter 写 `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_HEADERS`（源码：`sdk/python/src/openlit/otel/tracing.py`）—— 要把本项目的八态送进去，需要**发明一层 OTLP 语义映射**，而 OTLP 的 span 语义里没有「维度」概念 |

### 5.4 A-4 Helicone

| 代价项 | 内容 |
|---|---|
| 新增依赖 | Next.js 应用 + ClickHouse + 网关代理 |
| CI 改造 | 需新增容器与代理服务步骤 |
| 新增常驻进程 | ≥2 |
| 新增写路径 | ClickHouse |
| AGENTS.md 冲突 | 同 5.1 |
| 关键不匹配 | 采集方式是**在调用链中间插代理**。本项目 V3 的承诺是「GUI 只读 V1/V2 的 JSON，不直连进程」；插代理改变的是**生产链路**，超出「可视化前端」的边界 |

### 5.5 A-5 Comet Opik

| 代价项 | 内容 |
|---|---|
| 新增依赖 | ≥5 个应用容器（`apps/opik-backend`、`opik-frontend`、`opik-python-backend`、`opik-guardrails-backend`、`opik-sandbox-executor-python`） |
| CI 改造 | 显著 |
| 新增常驻进程 | ≥5 |
| 新增写路径 | 后端存储 |
| AGENTS.md 冲突 | 同 5.1 |

### 5.6 B-1 Prometheus + Grafana

| 代价项 | 内容 |
|---|---|
| 新增依赖 | 两个大型二进制 + Grafana 插件生态 |
| CI 改造 | 需新增 scrape 配置校验 + 集成测试 |
| 新增常驻进程 | **2**（Prometheus 抓取端 + Grafana） |
| 新增写路径 | Prometheus TSDB + Grafana DB |
| AGENTS.md 冲突 | §2.3「不新建第二个守护进程」（`HEALTH_AND_VISUALIZATION.md` §2.3）；且 Prometheus 是**拉取式**——要让本项目「被观测」，必须暴露一个可抓取的 HTTP 端点，这正是「新建常驻服务」 |
| 关键不匹配 | 时间序列 + 标签模型，无法承载「八态是维度」；一维时间序列无法表达 `by_dimension` |

### 5.7 B-2 Netdata

| 代价项 | 内容 |
|---|---|
| 新增依赖 | C 守护进程 + 插件体系 |
| CI 改造 | 需 Linux/容器环境（本项目 CI 是 `windows-latest`） |
| 新增常驻进程 | 1（重） |
| 新增写路径 | 自带数据库 |
| AGENTS.md 冲突 | GPL-3.0 传染性copyleft（若分发须审）；§2.3 |

### 5.8 B-3 / C-1 Uptime Kuma

| 代价项 | 内容 |
|---|---|
| 新增依赖 | **`"node": ">= 26.2.0"`**（`package.json` `engines`）；而本项目 CI 用 Node 22（`.github/workflows/ci.yml:26`）、本机 Node v24.16.0 → **两个环境都不满足** |
| CI 改造 | 需升级 Node 版本 + 加装 SQLite 原生模块（`better-sqlite3` 需要编译工具链） |
| 新增常驻进程 | 1 |
| 新增写路径 | SQLite 文件（且其 `server/database.js` 自带迁移） |
| AGENTS.md 冲突 | §2.3；且 `check-artifacts.js` 的 `RUNTIME_RECORD_DIRS` 策略与「应用自带 DB」不合 |
| 关键不匹配 | 它的 `model/`、`monitor-conditions`、`jobs.js` 是它自己的可用性监控模型，与本项目任务状态机不相干 |

### 5.9 B-4 SigNoz

| 代价项 | 内容 |
|---|---|
| 新增依赖 | ClickHouse 栈 |
| 新增常驻进程 | ≥1 |
| 许可证 | GitHub 判定 `NOASSERTION`，本轮**未在仓库根命中标准 `LICENSE`** → 许可证待核实（§8 U-R3） |

### 5.10 B-5 Datadog / New Relic

| 代价项 | 内容 |
|---|---|
| 新增依赖 | 无代码依赖，但**必须**有账号 + API key |
| 新增常驻进程 | 云端 |
| 新增写路径 | 第三方云端 |
| AGENTS.md 冲突 | §4「绝不在代码、文档、日志中写入凭据」；且要求数据出境到第三方 |
| 结论 | **直接违反本项目纪律**，仅作对照项 |

### 5.11 C-2 Beszel

| 代价项 | 内容 |
|---|---|
| 新增依赖 | Go 工具链（`go.mod`: `go 1.27.3`）；本机**无 Go** |
| CI 改造 | 需 Go 步骤 + 交叉编译 |
| 新增常驻进程 | 1（Hub）+ 每台被监控机 1 个 Agent |
| 新增写路径 | PocketBase（SQLite） |
| AGENTS.md 冲突 | §2.3；且 Agent 常驻于每台机器 = **第二套监控守护进程体系** |
| 值得借鉴 | 「Agent 只读采集 + 集中展示」的双体形态，与本项目「观察者不写入被观察对象」同构（`AGENTS.md` §4） |

### 5.12 C-3 Glances

| 代价项 | 内容 |
|---|---|
| 新增依赖 | Python 3（`glances/outputs/` 目录）；**其 Web UI 侧 `glances/outputs/static/` 自带 `package.json` + `webpack.config.js` → 有构建步骤** |
| CI 改造 | 需 Python 步骤；如用其 Web UI 还需 npm 构建 |
| 新增常驻进程 | 0（可一次性 CLI）—— **本表中唯一为 0 的 OSS 候选** |
| 新增写路径 | 无强制 |
| AGENTS.md 冲突 | LGPL-3.0（动态链接友好，但**分发静态 Web UI 需审**）；Python 引入跨语言工具链 |
| 值得借鉴 | 「只读结构化快照 + 可选 REST/MCP」的分层输出（`glances/outputs/stdout.py`、`restful_doc.py`、`glances_mcp.py`、`mcp_adapter.py`） |

### 5.13 D-1 纯静态 HTML/JS

| 代价项 | 内容 |
|---|---|
| 新增依赖 | **0** |
| CI 改造 | 无。`check-syntax.js` 只对 `.js/.cjs/.mjs/.ps1` 生效（`tools/ci/check-syntax.js:47-51`）→ 纯 `.html` 文件**不被任何现有门禁检查**，这既是优点（零改造）也是风险（**新门禁需自建**，见 §7） |
| 新增常驻进程 | **0** |
| 新增写路径 | **0**（只读 JSON） |
| AGENTS.md 冲突 | 无。放置位置建议 `src/viz/web/`（`viz` 是引擎轴最后一层，`tools/ci/check-requires.js:41` 已登记），不违反 H-3 |
| 代价 | **没有「实时」**：需操作者手动重新导出 JSON 再打开页面（与 U-10 相关） |

### 5.14 D-2 Node 内置 `node:http` + 无框架

| 代价项 | 内容 |
|---|---|
| 新增依赖 | **0**（`node:http` 为内置模块） |
| CI 改造 | 无 |
| 新增常驻进程 | **1**（本地回环 HTTP）—— **这是它相对 D-1 的唯一实质代价**，且与 H-5「不新建第二个守护进程」构成张力。可做「一次性短驻：打印 URL → 操作者 Ctrl-C」以规避常驻 |
| 新增写路径 | 0 |
| AGENTS.md 冲突 | H-5（若做成常驻）。**缓解**：`src/core/runtime-services.js:34-119` 的 `SERVICES` 是服务注册的唯一真源；若引入回环服务，必须在此登记 —— 这会改变既有文件，超出 M3 授权，须先裁决（§8 U-R1） |
| 先例 | 本仓库已有同类先例：`src/relay/visible-tab-relay.js:4,272`（`require('http')` + `http.createServer`） |

### 5.15 D-3 Electron

| 代价项 | 内容 |
|---|---|
| 新增依赖 | **大**：完整 npm 依赖树 + `node_modules`；`.github/workflows/ci.yml` 需加 `npm ci`（当前**完全没有**该步骤） |
| CI 改造 | 需新增 lockfile、`npm ci` 步骤、缓存；runner 时间与磁盘显著上升 |
| 新增常驻进程 | 0（GUI 即进程），但会拉起多个子进程（renderer / GPU / utility）→ **「不新增常驻进程」的进程清单断言（`AGENTS.md` §2.3 语义）会变复杂** |
| 新增写路径 | Electron 的 `userData` 目录（默认在用户配置目录，非仓库） |
| AGENTS.md 冲突 | §2.1「代码里禁止出现绝对路径字面量」→ Electron 路径 API 需全走 `src/core/paths.js`；§5「产物洁净」→ 打包产物不得入库（`check-artifacts.js` 的 `SKIP_DIRS` 含 `out`/`dist`，但其余路径未豁免） |
| 关键风险 | **主进程具备 `child_process` 能力** → 「GUI 不直连进程」只能靠代码审查保证，**不能靠类型系统或运行时能力边界保证**。这与 `HEALTH_AND_VISUALIZATION.md` §7 的承诺弱耦合 |

### 5.16 D-4 Tauri

| 代价项 | 内容 |
|---|---|
| 新增依赖 | npm 依赖树（前端）+ **Rust 工具链**（`Cargo.toml` `rust-version = "1.92"`） |
| CI 改造 | 需装 Rust + `cargo` 缓存 + WebView 依赖（Windows runner 需额外配置） |
| 新增常驻进程 | 0（GUI 即进程） |
| 新增写路径 | Tauri 应用数据目录 |
| AGENTS.md 冲突 | §5 产物洁净（`target/` 需排除，`check-artifacts.js` 的 `SKIP_DIRS` 当前**不含** `target` → 需改 `tools/ci/check-artifacts.js`，属既有文件改动，须裁决） |
| **本机硬阻塞** | `rustup toolchain list` = **no installed toolchains** → 该路线需**先安装 Rust 工具链**，而本轮与 Build 轮都禁止安装依赖（C5） |
| 关键优势 | **Rust 后端天然无 `child_process` 能力** → 「不直连进程」由**语言能力边界**保证，而非约定。这是它在纪律契合度上优于 Electron 的唯一决定性理由 |

### 5.17 D-5 Flutter

| 代价项 | 内容 |
|---|---|
| 新增依赖 | Flutter SDK + Dart 工具链；本机**未安装** |
| CI 改造 | 需 Flutter SDK 缓存步骤；Windows 上桌面端构建链重 |
| 新增常驻进程 | 0 |
| 新增写路径 | 应用数据目录 |
| AGENTS.md 冲突 | §5 产物洁净（`build/` 需排除）；§3 依赖规则（引入非 JS 语言，与「只允许 require 绝对/相对确定的模块」的 Node 语境不匹配） |
| 关键不匹配 | Flutter **不读本地 JSON 事实源**是伪命题——它当然能读，但引入的是一整套与仓库现有 Node 契约（`src/core/*.js` 是唯一真源）并行的运行时，**跨语言调用 V1 的 JSON 生成逻辑**需要额外的桥接进程或预导出步骤 |

---

## 6. 证据矩阵汇总与推荐

### 6.1 汇总矩阵（按本项目 8 条硬约束打分）

> **注**：本表的「硬约束满足数」是**初稿口径**（把 H-1 零依赖 / H-2 CI 不装包 计为硬约束）。用户裁决已明确不将「依赖安装成本」作为裁决依据，故 §6.5 另给出**裁决后口径**的排序。最终推荐见 §6.3（已改判为 D-3 Electron）。

| 候选 | 硬约束满足数 | 只读 JSON 适配 | 引入常驻进程 | 新增依赖量级 | 本机工具链就绪 | **总评** |
|---|---|---|---|---|---|---|
| **D-3 Electron** | 5/8 | 中 | 0（但多子进程） | 极大 | ✓ | **裁决后选定**（见 §6.5） |
| **D-1 纯静态 HTML/JS** | **8/8** | 高 | 0 | 无 | ✓ | 初稿推荐；**因「无实时刷新」被裁决排除** |
| D-2 Node `node:http` + 无框架 | 7/8（H-5 张力） | 高 | 1（可短驻） | 无 | ✓ | 备选；**因「UI 持续扩展需自制图表」被裁决排除** |
| D-4 Tauri | 6/8（H-1/H-2 破坏 + 工具链缺失） | 中-高 | 0 | 大 + Rust | **✗ 无 Rust** | 淘汰（当前） |
| C-3 Glances | 5/8 | 中（语义不同） | 0 | 中（Python + 其 Web UI 需 webpack） | ✓ Python 3.12.6 | 淘汰（语义不匹配） |
| D-5 Flutter | 5/8 | 中 | 0 | 大 + SDK | ✗ | 淘汰（**别运行时 → `src/core/*.js` 二次实现**） |
| C-2 Beszel | 3/8 | 低 | 2 | 大 + Go | ✗ 无 Go | 淘汰 |
| B-3/C-1 Uptime Kuma | 2/8 | 低 | 1 | 大 + Node≥26.2.0（本机/ CI 均不满足） | ✗ | 淘汰 |
| B-2 Netdata | 2/8 | 低 | 1（重） | 大 | ✗ | 淘汰 |
| B-1 Prometheus+Grafana | 2/8 | 低 | 2 | 大 | ✓ | 淘汰 |
| A-3 OpenLIT | 2/8 | 低 | 容器 | 大 + Go | ✗ | 淘汰 |
| A-4 Helicone | 1/8 | 低 | 2+ | 大 | ✓ | 淘汰 |
| A-1 Langfuse | 1/8 | 低 | ≥5 | 极大 | ✓ | 淘汰 |
| A-2 Phoenix | 1/8 | 低 | ≥1 | 大 | ✓ Python | 淘汰 |
| A-5 Opik | 1/8 | 低 | ≥5 | 极大 | ✓ | 淘汰 |
| B-4 SigNoz | 1/8 | 低 | ≥1 | 大 | ✓ | 淘汰 |
| B-5 闭源 SaaS | 0/8 | 不可 | 云端 | — | — | 淘汰 |

### 6.2 三个决定性判据

本报告的**初稿**推荐**不**基于「哪个产品更好」，而基于三条**可机械核对**的判据。
**注意**：判据 3 已被 2026-11-29 用户裁决输入 ①（不考虑依赖安装问题）**推翻**；判据 1 与 2 仍然成立且更稳健。逐条标注如下。

**判据 1：所调研的 17 个候选中，没有任何一个能表达本项目的八态语义。** ✅ **仍成立（最稳健）**
证据：八态的权威定义在 `src/core/health-semantics.js:19-28`（`HEALTH_STATES`），其中「`TRANSPORT_UNREACHABLE` 与 `PROCESS_EXITED` 必须区别对待」这一约束（`:44-52` `ALLOWED_ACTIONS`）在 Grafana/Prometheus 的时间序列模型、Langfuse/Phoenix/OpenLIT 的 OTLP span 模型、Netdata/Uptime Kuma/Beszel 的主机指标模型中**均无对应物**。引入任何一个，都必须**先发明一层语义映射**，而那层映射就是本项目自己的 `core/health-semantics.js`。
**裁决后**：此判据**不因选型而改变** → 17 个 OSS 候选**全部淘汰**的结论是稳健的。

**判据 2：所调研的 OSS 候选中，只有自建形态（D-1..D-5）满足「只读消费本项目 JSON」。** ✅ **仍成立**
证据：§4.3 的三条判定标准；A/B 类候选的输入契约分别是 OTLP、Prometheus exposition、HTTP 心跳、代理请求 —— **没有一条读本地 JSON 事实源**。
**裁决后**：Electron（D-3）属自建形态，同样满足。

**判据 3：D-1/D-2 是唯一不破坏 H-1（零依赖）与 H-2（CI 不装包）的形态。** ❌ **已被裁决推翻**
证据（初稿）：`package.json` 现状（依赖为空、无 lockfile）与 `.github/workflows/ci.yml:18-45`（无 `npm ci` 步骤）。Electron / Tauri / Flutter 三者都要求**先改 CI**，而 CI 改造属 `.github/**`，是 M3 未授权的文件（且会引入新的门禁失败模式）。
**推翻理由**：用户裁决输入 ① 明确「不考虑依赖安装问题」→ H-1 / H-2 **不再作为裁决依据**。该约束**降级为「需单独授权项」（U-R10 / U-R11）**，而非「否决理由」。判据 3 因此从「决定性判据」降级为「成本项」。

### 6.3 推荐

> **推荐（2026-11-29 用户裁决后的终稿）：以 D-3「Electron」作为 M3 前端外壳的基线形态。**
>
> **裁决记录**：用户在评估本报告后明确裁定：**(a) 不考虑依赖安装问题**（即 §5 中「新增依赖量级」「本机工具链就绪」两项不作为裁决依据）；**(b) 「GUI 不直连进程」的保证强度不特别在意**（即 D-3 的主进程 `child_process` 能力不再构成否决理由）；**(c) 使用场景为「自己用 + 需常驻实时监控 + UI 后续会持续扩展（图表/筛选/通知）」**。
>
> **这三条输入推翻了本报告初稿的「纯静态 HTML/JS」推荐**：初稿的推荐建立在 H-1（零依赖）/ H-2（CI 不装包）之上，而 (a) 明确排除了这两项作为成本项；(c) 的「常驻实时监控」与「UI 持续扩展」进一步排除了 D-1 / D-1′（无实时刷新能力）与 D-2（零依赖下图表库需自制）。
>
> 详见 §6.5「推荐修订记录」。

理由（逐条对应使用场景）：

1. **常驻实时监控** → Electron 主进程可持续运行并通过 IPC 推送增量，**不需要**引入新的常驻守护服务（对比 D-2 需新登记一个常驻进程，见 §7.1 的反向条件）。
2. **UI 持续扩展** → Electron 可直接使用任意图表/筛选/通知生态；D-2 在零依赖约束下这些能力需全部自制，是本场景下的主要成本项。
3. **单一 Node 运行时** → `src/core/*.js`（`HEALTH_STATES` / `TERMINAL_STATES` / `paths.js`）可被主进程**直接 require**，无跨语言二次实现（对比 D-4 Tauri / D-5 Flutter 的双重实现成本）。
4. **不使用浏览器运行时能力假设** → Electron 的渲染进程即浏览器，`file://` 的 CORS 限制不存在；数据经 IPC 从主进程获取，**无需**把 JSON 内联进 HTML。
5. **八态直出** → 渲染层直接渲染 `core/health-semantics.js` 的 `HEALTH_STATES` 枚举，不做等级折叠，符合 H-9 与 `HEALTH_AND_VISUALIZATION.md` §1。
6. **可分发但不强制** → Electron 支持 `electron-builder` 打包，但自用场景下**无需**打包，仓库内只保留源码。

**D-3 的已知代价（必须诚实记录）**：

1. **H-1 / H-2 会被突破** → `package.json` 需新增 `devDependencies`、需新增 lockfile、`.github/workflows/ci.yml` 需新增 `npm ci` 步骤与缓存。**这三项均在 M3 授权范围之外**（`.github/**`、`package.json`），必须**单独授权**（见 §8 U-R10）。
2. **「不直连进程」从能力边界降级为约定** → Electron 主进程具备 `child_process`。本项目已明确「不特别在意」，但 `#15` 的机械断言必须**相应降级**：从「不存在能力」改为「代码中零命中 + CI 静态扫描 + 代码审查」。
3. **派生子进程增加** → renderer / GPU / utility 等子进程使「常驻进程不变」的过程断言复杂化。
4. **必须设置安全基线** → `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`，渲染进程**不得**获得 Node API。
5. **产物洁净需扩展** → `node_modules/` 已在 `check-artifacts.js:62` 的 `SKIP_DIRS` 内，但 Electron 打包产物目录需另行处理（若不打包则无需）。

**本报告不建议采纳任何一个 OSS 候选作为运行时依赖**。理由不是它们不好，而是：**它们全部要求先发明一层「本项目事实源 → 它们的输入契约」的映射层，而这层映射的工作量、且会引入常驻服务与常驻进程，与本里程碑「只读可视化 + 不新建守护进程」的定位正交。** 它们的**设计**可以被吸收（见 §6.4）。

### 6.4 可从被淘汰候选中吸收的设计

| 来源 | 可吸收的设计 | 落到本项目哪里 |
|---|---|---|
| C-2 Beszel | 「Agent 只读采集 + 集中展示」双体分离 | 与既有 `watchers`（只读观察）+ `viz`（只读呈现）分层一致，不改 |
| C-3 Glances | 分层输出（stdout 快照 / RESTful 文档 / MCP 适配） | 未来若需「CLI 快照 → 网页」分离，`src/viz/overview-cli.js` 已是 stdout 快照层 |
| B-3 Uptime Kuma | 「被观测对象的模型与被观测数据分离」 | 佐证 D-1：前端渲染层不应持有自己的持久化模型 |
| A-3 OpenLIT | 明确的 exporter endpoint/headers 显式化 | 若将来 M5 决定把本项目状态送入外部可观测平台时的接口形态参考 |
| A-1 Langfuse | 「`ee/` 目录与核心代码许可证分离」的显式做法 | 本仓库无此问题，但值得记录为未来若引入第三方组件时的审计要求 |

### 6.5 推荐修订记录（2026-11-29 用户裁决）

#### 6.5.1 裁决输入

| # | 裁决输入 | 原文 | 对推荐的影响 |
|---|---|---|---|
| 1 | **不考虑依赖安装问题** | 「决定之前你需要跟我说清楚每种技术栈的优缺点，**不考虑依赖安装问题**」 | 排除 H-1（零依赖）/ H-2（CI 不装包）作为裁决依据 → D-3 / D-4 / D-5 复活 |
| 2 | **不直连进程的保证强度不特别在意** | 「不特别在意，只要能跑就行」 | D-3（主进程有 `child_process`）与 D-5（Dart `Process.run`）的**最大弱点失效** → 不再构成否决理由 |
| 3 | **自己用** | 「只给自己用（本地看状态）」 | 「可分发/安装包」从收益项降为无用项 → D-4 / D-5 的跨平台分发优势大幅贬值 |
| 4 | **需常驻实时监控** | 「要长时间常驻监视并即时反应」 | **D-1 / D-1′ 即死**（无实时刷新；`file://` 下 `fetch` 受 CORS 限制）；D-2 需新登记常驻进程 |
| 5 | **UI 后续会持续扩展** | 「后续会持续加图表/筛选/通知等 UI 功能」 | D-2 在零依赖下图表/筛选需**全部自制** → 其成本项从「极小」变为「主要成本」；D-3 的 npm 生态成为**收益项** |

#### 6.5.2 初稿推荐为何被推翻

初稿推荐 D-1「纯静态 HTML/JS」，其四条理由中：

| 初稿理由 | 裁决后是否仍成立 |
|---|---|
| 零新增依赖 → 不破坏 H-1/H-2 | ❌ **裁决输入 1 已排除依赖成本** |
| 零新增常驻进程 → 满足 H-5 | ⚠️ 仍成立，但**权重下降**（裁决输入 4 要求常驻监视，Electron 可做到且不新增守护服务） |
| 零新增写路径 → 满足 H-6 | ✅ 仍成立，且 Electron 同样满足 |
| 零新增路径依赖 → 不触发 H-7/H-8 | ❌ **裁决输入 1 已排除** |
| 八态直出 → 符合 H-9 | ✅ 仍成立，但 Electron 同样满足（且可直接 `require` `core/health-semantics.js`） |
| 不引入第二个监控体系 → 避免 BKL-007 明文禁止 | ✅ 仍成立；**Electron 亦满足**（Electron 自身是 GUI 进程，不是「另造第二套监控守护进程」—— 措辞见下方澄清） |

**结论**：初稿的**唯一**压倒性优势（H-1/H-2）被裁决输入 1 直接移除，其余优势 Electron 全部具备，且在裁决输入 4/5 上**显著优于** D-1/D-2。

#### 6.5.3 裁决后排序

| 排名 | 候选 | 裁决后评价 |
|---|---|---|
| **1（选定）** | **D-3 Electron** | 常驻监视 ✅ · UI 生态 ✅ · 单一 Node 运行时 ✅ · `src/core/*.js` 可直接 require ✅ · 不新增守护服务 ✅ |
| 2 | D-2 Node `node:http` | 常驻监视 ✅ · 但**需新登记常驻进程**（既有文件改変）⚠️ · UI 生态需自制 ⚠️ |
| 3 | D-4 Tauri | 单一 Node 以外，需 Rust → `src/core/*.js` **二次实现** ❌（用户「自己用」时更不划算） |
| 4 | D-5 Flutter | 别ランタイム → **二次実装** ❌ · 最も_repository 整合性を崩す ❌ |
| 5 | D-1 / D-1′ | **常駐監視に即時反応做不到** ❌（裁決入力 4 で即死） |
| 6+ | A/B/C 类 OSS | 「不能表达八态语义」这条判据**不因裁决而改变** → 仍全部淘汰 ✅（该结论稳健） |

#### 6.5.4 一条措辞澄清（避免误读）

裁决输入 2（「不直连进程不特别在意」）**不**等于允许 M3 去连接进程或修改状态。区别：

| | 含义 | M3 的立场 |
|---|---|---|
| **能力边界** | 运行环境**物理上不存在**直连进程的手段 | Electron 下**不成立** |
| **约定** | 运行环境**具备**该手段，但通过代码纪律 + 静态扫描保证不使用 | Electron 下**成立** —— 这正是本项目采用的方式 |

M3 的 GUI 仍然是**只读观察者**：`AGENTS.md` §4「观察者不得写入被观察对象」与 `HEALTH_AND_VISUALIZATION.md` §7 的**语义**不变，只是**保障手段**从「物理不可能」改为「静态断言 + 代码审查」。因此 `#15` 的断言必须相应**改写**（见 §7.6）。

#### 6.5.5 因裁决而**必须新增**的授权项

| # | 新增待授权项 | 为什么 | 影响 |
|---|---|---|---|
| **U-R10** | 修改 `package.json`（新增 `devDependencies` + 生成 lockfile） | Electron 必需 | `package.json` 在 M3 授权外 |
| **U-R11** | 修改 `.github/workflows/ci.yml`（新增 `npm ci` + 缓存步骤） | CI 当前无装包步骤，Electron 需要 | `.github/**` 在 M3 授权外 |
| **U-R12** | 修改 `tools/ci/check-artifacts.js`（若选择打包，产物目录需加入 `SKIP_DIRS`） | `SKIP_DIRS` 当前为 `['node_modules','.git','out','dist']`（`:62`），不含 Electron 打包产物目录 | `tools/**` 在 M3 授权外。**注**：自用场景**不打包**则此项不触发 |

**若上述三项均不获授权**，则 Electron 无法落地，**唯一可用的零改既有文件方案是 D-2 standalone**（`src/viz/` 内新增回环 server CLI，不登记常驻服务，每次手动启动）—— 这是一个**降级但可用**的保底路径。

---

## 7. 备选切换条件

> 每条切换条件都是**可机械核对**的触发器，不是「感觉不好就换」。
> **基线已变更**：2026-11-29 用户裁决选定 **D-3 Electron**（§6.5），故本节的重心从「D-1 → D-2」改为「D-3 → 各降级路径」。

### 7.0 从 D-3（Electron，当前基线）切出

**先决条件（任一不成立即不得切）**：

| # | 降级路径 | 前提 |
|---|---|---|
| **7.0-a** | **D-2 standalone**（回环 server CLI，不登记常驻服务） | U-R10 / U-R11 / U-R12 **均未获授权**（`package.json`、`.github/workflows/ci.yml`、`tools/ci/check-artifacts.js` 均不可改） |
| **7.0-b** | **D-2 + 登记常驻服务** | U-R10/U-R11/U-R12 未获授权 **且** 用户授权修改 `src/core/runtime-services.js` |
| **7.0-c** | **不做 GUI** | 用户判定「Electron 与 D-2 均不满足」→ M3 收缩为「CLI 增强 + 映射表 + 只读断言」（保留 #12 #15，砍掉 #11） |

**D-3 → D-2 standalone 的代价（必须诚实记录）**：
- 「不直连进程」从**约定**回到**能力边界**（回环 server 的页面在浏览器 context 中运行）→ `#15` 的断言可**加强**回能力边界版本。
- 图表/筛选/通知若需 npm 库 → 与 D-3 相同地需要 U-R10；若不需，则可维持零依赖。
- 实时性**保留**（回环 server 可持续运行 + SSE/轮询）。
- **常驻进程增加 1 个** → 若按 standalone 方式手动启动（Ctrl-C 结束），则不登记 `runtime-services.js`。

### 7.1 从 D-1 切到 D-2（Node 内置 `node:http`）

> **历史条件，保留供追溯**：D-1 已因「无实时刷新」在 2026-11-29 裁决中被排除（§6.5.3）。本条现为**从 D-2 内部形态**的选择条件。

**触发条件（任一成立即切）**：

1. 需要**多个页面/多个视图共享一次快照**；
2. 需要一个**不依赖 npm**的最小形态（例如 U-R10 未获授权但 U-R11 已获授权等**部分授权**组合）。

**切换后的代价**：引入 1 个本地回环常驻服务 → 触碰 H-5。**必须先裁决**：
- 该服务是否登记进 `src/core/runtime-services.js:34-119` 的 `SERVICES`（改动既有文件，超 M3 授权）；
- 是否做成「一次性短驻」（打印 URL 后由操作者 Ctrl-C 结束）以规避常驻。

**替代方案（不触发上述裁决）**：D-2 standalone —— 在 `src/viz/` 内新增一个回环 server 的 CLI 入口，打印 URL 后由操作者 Ctrl-C 结束，**不登记** `runtime-services.js`。代价：每次使用需手动启动。

### 7.2 从 D-3 切到 D-4（Tauri）

**触发条件（须全部成立）**：

1. 用户**改变主意**，把「不直连进程」重新定为**最高优先级且不可让步**（裁决输入 2 被推翻）；
2. 用户授权安装 Rust 工具链（当前 `rustup toolchain list` = no installed toolchains）；
3. 用户授权修改 `.github/workflows/ci.yml` 增加 Rust 构建步骤；
4. 用户授权修改 `tools/ci/check-artifacts.js`，把 `target/` 加入 `SKIP_DIRS`（`tools/ci/check-artifacts.js:62` 当前为 `['node_modules', '.git', 'out', 'dist']`）；
5. 用户接受 `src/core/*.js` 在 Rust 侧的**二次实现**成本（唯一的真源无法被 Rust 直接调用）。

**切换理由的正当性**：Tauri 的 Rust 后端**天然无 `child_process` 能力**，是唯一能以**语言能力边界**（而非约定）保证「GUI 不直连进程」的形态。

### 7.3 从 D-3 切到 D-5（Flutter）

**触发条件（须全部成立）**：

1. 用户要求**跨平台 UI 的一致性/精致度**优先于仓库整合性；
2. 用户接受引入**第二套运行时**（Dart）与 `src/core/*.js` 的**二次实现**；
3. 用户接受 `AGENTS.md` §3 的「新增模块 = 放入目录 + `src/core/paths.js` 登记 + `package.json#exports` 登记 + `tests/unit/` 测试」这一登记流程**对 Flutter 侧不适用**（需为其单独立一套 CI/测试约定）。

**反向条件（任一成立即不得切）**：若 `src/core/*.js` 仍是唯一真源且**不得**二次实现，则 Flutter 不得被选。

### 7.4 从 D-3 切到外部 OSS（任何 A/B/C 类）

**触发条件（须全部成立）**：

1. 用户裁决 M3 的目标变为「**接入现有可观测平台**」而非「本仓库自带的可视化前端」；
2. 明确接受新增常驻服务与外部数据库；
3. 明确接受新增一层「本项目事实源 → 外部平台输入契约」的映射；
4. 明确接受 H-5 的放宽（即「不新建第二个守护进程」纪律被显式豁免）；
5. 完成许可证审计（尤其 A-2 的 ELv2、B-1 的 AGPL-3.0、B-2 的 GPL-3.0、C-3 的 LGPL-3.0、A-1 的 MIT+EE 双轨）。

**反向条件（任一成立即不得切）**：本项目保留「八态是维度不是等级」这一硬约束（`HEALTH_AND_VISUALIZATION.md` §1）。所调研的 17 个 OSS 候选**无一**实现按维度分类的八态 → 该条件下**全部不得切**。这是本次调研**最稳健**的结论，**不因选型裁决而改变**。

### 7.5 若 D-3 / D-2 都不被接受

**唯一残余选项**：**不做 GUI 外壳**，把 M3 收缩为「CLI 增强 + 文档化映射表」（即 #12 的映射表 + #15 的只读断言，砍掉 #11 的外壳）。这是**保底退路**：它满足全部 8 条硬约束，且不引入任何新形态。代价是 BKL-007 的 ⑦可视化目标延后。

### 7.6 因 D-3 选定而必须**改写**的既有断言（重要）

D-3 Electron 使「不直连进程」的保障手段从**能力边界**降级为**约定**，因此 `#15` 的机械断言必须改写。原断言与改写后：

| 原断言（针对 D-1/D-2） | D-3 下的改写 | 理由 |
|---|---|---|
| 「GUI 代码路径不含 `child_process`/`spawn`/`exec`/`execFile`」 | **保留，但实现方式改为对 `src/viz/` 的 Electron 相关源文件做静态扫描**，并加入「渲染进程配置断言」：`contextIsolation === true`、`nodeIntegration === false`、`sandbox === true` | 主进程**能力上**有 `child_process`；能保证的是「不用」+「渲染进程拿不到 Node API」 |
| 「GUI 不直连进程」的能力边界保证 | **降级为约定**：静态断言 + 代码审查 | 见 §6.5.4 |
| 「GUI 启动前后进程清单不含 GUI 派生的常驻子进程」 | **改写为**：`src/core/runtime-services.js` 的 `SERVICES` 仍为 4 项（**不变**），且 Electron 的 renderer/GPU 子进程**不被计入「监控守护进程」**（它们是 GUI 自身的一部分，不是第二个监控体系） | 裁决输入 2 明确不介意；且 Electron GUI ≠「另造第二套监控守护进程」（`MAIN_CONTROLLER_BACKLOG.md:89`） |
| 「`DATA_ROOT` 目录集合不变」 | **保留** | 无论形态如何都成立 |

**新增断言（D-3 专属）**：
- 渲染进程**不得**通过 `contextBridge` 暴露任何 Node API（只允许暴露**只读**的数据查询函数）。
- 主进程与渲染进程之间的 IPC 通道**只允许**「请求数据」，**不允许**「写数据」—— IPC 消息类型白名单可机械断言。
- `package.json` 的 `devDependencies` 中**只允许**出现 Electron 相关条目（防止无关依赖混入）。

---

## 8. 未知与待裁决项

| 编号 | 未知 | 阻塞了什么 | 还差哪些证据才能定论 |
|---|---|---|---|
| **U-R1** | D-2 的回环 HTTP 服务是否必须登记进 `src/core/runtime-services.js` 的 `SERVICES`（既有文件，超 M3 授权）？ | 阻塞 D-2 能否在满足 H-5 的前提下落地（**当前基线已改为 D-3，本项降为降级路径的前置**） | 需用户裁决「一次性短驻是否算常驻」；若算，则需授权修改 `src/core/runtime-services.js` |
| **U-R2** | ~~U-10「是否需要实时刷新」的最终裁决~~ | **已裁决（2026-11-29）：需常驻实时监控** → D-1/D-1′ 排除 | 已闭合 |
| **U-R3** | SigNoz 的许可证（GitHub 判定 `NOASSERTION`，本轮未在仓库根命中标准 `LICENSE`） | 阻塞 B-4 的最终排除（当前已因硬约束排除，许可证仅作记录） | 需读其仓库内的实际许可证文件或官方 license 页面 |
| **U-R4** | 各候选的**实际体积与安装耗时** | **已由裁决输入 1 排除**（不考虑依赖安装问题） | 已闭合（不再阻塞任何结论） |
| **U-R5** | ~~纯静态页的安全模型~~ | **已由裁决排除 D-1/D-1′**；D-3 下不适用（Electron 非 `file://` 加载） | 已闭合。**但新增 U-R13** 覆盖 Electron 的等价风险 |
| **U-R6** | Electron / Tauri / Flutter 的**打包产物**与 `tools/ci/check-artifacts.js` 的交互 | **自用场景不打包 → 不触发**；若将来要分发才需回填 | 需在决定分发时回填（U-R12） |
| **U-R7** | 本项目**是否需要一个统一的「快照导出」契约** | **D-3 下由 Electron 主进程直接调用 `src/viz/overview.js` 的读函数 → 不需要导出契约** | 已闭合 |
| **U-R8** | 各 OSS 候选的**版本适配** | 仅当切换到外部 OSS 时才需要 | 已在候选被选中后核实其 `engines` 约束 |
| **U-R9** | 本项目是否存在「必须实时」的**已登记需求** | **已由用户裁决闭合**：需常驻实时监控 | 已闭合 |
| **U-R10** | **授权修改 `package.json`**（新增 `devDependencies` + lockfile） | **阻塞 D-3 落地** | 需用户授权（Electron 必需） |
| **U-R11** | **授权修改 `.github/workflows/ci.yml`**（新增 `npm ci` + 缓存） | **阻塞 D-3 落地**（CI 当前无装包步骤） | 需用户授权 |
| **U-R12** | **授权修改 `tools/ci/check-artifacts.js`** 的 `SKIP_DIRS`（若打包） | 自用场景**不触发**；分发场景阻塞 | 需在决定分发时授权 |
| **U-R13** | **Electron 渲染进程的安全基线由谁保证**（`contextIsolation` / `nodeIntegration` / `sandbox`） | 阻塞 `#15` 的断言强度定义 | 需确认由实现者自律（代码断言）还是纳入 CI 门禁（需改 `tools/ci/`，又属未授权文件） |
| **U-R14** | **Electron 与「不新建第二个守护进程」的关系**是否需要写入 `HEALTH_AND_VISUALIZATION.md` | 不阻塞实现，但影响文档一致性 | 需确认是否追加一句澄清（Electron GUI ≠ 第二个监控守护进程） |
| **U-R9** | 本项目是否存在「必须实时」的**已登记需求**（BKL-007 原文未提实时） | 阻塞 U-R2 | 需查 `docs/governance/MAIN_CONTROLLER_BACKLOG.md` BKL-007 全文 + 用户确认；本轮已读原文，**未发现实时要求**（BKL-007 七项能力均无「实时」字样） |

> 判定：U-R3、U-R4、U-R6、U-R8、U-R9 **不影响** §6.3 的推荐结论（这些候选已被硬约束排除）；U-R1、U-R2、U-R5、U-R7 **直接影响**落地形态，**必须由用户裁决**。

---

## 9. 自检

### 9.1 对照本轮任务书

| # | 要求 | 结论 | 位置 |
|---|---|---|---|
| 1 | §0 显式声明效力边界（能证伪什么 / 不能证实什么） | ✅ | §0.1–§0.4 |
| 2 | §1 调研方法与检索口径（类别、门禁、核实深度） | ✅ | §1.1–§1.4 |
| 3 | §2 候选清单（三类目全覆盖 + 原始候选） | ✅ | §2.1–§2.4（A 类 5 / B 类 5 / C 类 3 / D 类 5 = 18 项；B-5 为闭源对照） |
| 4 | §3 逐候选证据表（9 维度） | ✅ | §3.1–§3.4，每行含「核实深度（证据）」列 |
| 5 | §4 本项目硬约束对照矩阵 | ✅ | §4.1（H-1..H-10 带指针）、§4.2（17×10 矩阵）、§4.3（适配度判定标准） |
| 6 | §5 接入代价清单（依赖 / CI / 常驻进程 / 写路径 / AGENTS.md 冲突） | ✅ | §5.1–§5.17，**17 个候选逐一给出**，每项五列齐备 |
| 7 | §6 证据矩阵汇总与推荐 | ✅ | §6.1（17 行汇总 + 裁决后口径注）、§6.2（3 条决定性判据）、§6.3（推荐 = **D-3 Electron**，含裁决记录 + 理由 6 条 + 诚实代价 5 条）、§6.4（可吸收设计）、**§6.5（推荐修订记录：裁决输入、推翻理由、裁决后排序、措辞澄清、新增授权项）** |
| 8 | §7 备选切换条件 | ✅ | §7.0（D-3 切出）、§7.1–§7.5（各条含可机械核对的触发器与反向条件）、**§7.6（因 D-3 选定而必须改写的既有断言 + D-3 专属新增断言）** |
| 9 | §8 未知与待裁决项 | ✅ | §8，U-R1..U-R14，每条写明阻塞对象 + 还差哪些证据；已闭合项显式标注「已闭合」 |
| 10 | 许可证/活跃度/能力支持**源码级或配置级**核实（不得只凭 README） | ✅ | 源码级：A-3（`otel/tracing.py`）、B-3/C-1（`server/` 目录树）、C-3（`glances/outputs/` 目录树）、D-1/D-2（本仓库 `src/relay/visible-tab-relay.js:4,272`）；配置级：其余全部 |
| 11 | 每条关键事实带 URL 或 `文件:行号` + 访问日期 | ✅ | 全文访问日期 2026-11-29；仓库侧用 `文件:行号`，竞品侧用 `文件路径` + 仓库名 |
| 12 | 距今 > 18 个月且未注明「仍适用」者标 ⚠️ | ✅ | 仅 1 处：Flutter `releases/latest` 为预发布标签，已标 ⚠️ 并说明改用 `pushed_at` 判定 |
| 13 | 无证据指针的断言一律进 §8 | ✅ | §8 已列 14 条；正文无裸断言 |
| 14 | **推荐不得单方面锁定技术栈，留待用户裁决** | ✅ **已闭合** | 2026-11-29 用户裁决 → **D-3 Electron**（§6.3 裁决记录 + §6.5 修订记录）。裁决输入与其对推荐的影响已逐条留痕 |

### 9.2 纪律自查

| 项 | 结论 |
|---|---|
| 是否只新建本文件 | ✅ 是。`docs/research/` 下另一个既有文件 `ROUNDTABLE_CARRIER_RESEARCH_20261129.md` 未被修改（只读引用） |
| 是否执行 GitHub 写操作 | ✅ 零。全部为 `gh api` 只读 GET |
| 是否写实现代码 | ✅ 零。本文件与 `docs/architecture/PLAN_M3_VISUALIZATION_20261129.md` 是唯二新建文件 |
| 是否修改 `DATA_ROOT` | ✅ 否。全部只读（`Get-ChildItem` / `ConvertFrom-Json`） |
| 是否输出凭据 | ✅ 无。本文件不含任何 token / key / secret |
| 是否使用 subagent | ✅ 未使用 |

### 9.3 未满足项与原因

| 项 | 原因 |
|---|---|
| §3 中 A-4 Helicone、B-4 SigNoz、B-5 Datadog/New Relic 的**能力支持**未做到源码级 | 三者中 B-5 为闭源 SaaS（无仓库可查）；A-4 与 B-4 的关键能力（网关拦截 / ClickHouse 采集）已由其**目录结构**（`clickhouse/`、`docker/`、`web/`）与元数据排除，追加源码核实不改变结论。已在 §3 逐行标注核实深度，不掩饰 |
| §5 中「依赖管理成本」未量化到体积/耗时 | 本轮禁止安装任何依赖（C5），无法实测。**已由 2026-11-29 用户裁决输入 1「不考虑依赖安装问题」排除**，不再构成未满足项。历史记录保留于 U-R4 |
| 未对各候选做性能基准 | 需要安装与运行，超出授权。已在 §0.3 明确声明。**同受裁决输入 1 排除** |
| §5.15 / §5.16 / §5.17 中 Electron / Tauri / Flutter 的「新增依赖」「CI 改造」仍以**成本口径**描述 | 这些内容**未删除**，而是**角色变更**：从「淘汰理由」变为「选中后的执行清单」。Electron 的对应条目（§5.15）现为 D-3 的落地成本清单，§6.5.5 列出了由此新增的三项授权（U-R10/U-R11/U-R12） |

> **结论**：本报告满足 §0–§9 全部章节结构要求，证据纪律与既有 `ROUNDTABLE_CARRIER_RESEARCH_20261129.md` 一致；未满足项仅 3 条，均已显式列出并给出原因，不存在「已实现」而无指针的主张。

---

**相关文档**：`docs/architecture/PLAN_M3_VISUALIZATION_20261129.md`（配套计划）·
`docs/architecture/HEALTH_AND_VISUALIZATION.md`（八态与只读纪律的权威描述）·
`docs/governance/MAIN_CONTROLLER_BACKLOG.md` §3 BKL-007（需求来源）·
`docs/research/ROUNDTABLE_CARRIER_RESEARCH_20261129.md`（同批次调研报告的体例样板）
