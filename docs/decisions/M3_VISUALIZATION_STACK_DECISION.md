# M3 可视化前端技术选型决策记录（V3）

> 状态：**已裁决 · 已落地** · 决策日期 2026-11-29 · 归属 Milestone M3 · Issue #19
> 决策人：用户（Main Controller 记录）
> 上游依据：`docs/research/M3_VISUALIZATION_STACK_COMPETITOR_RESEARCH_20261129.md` §6.5

---

## 1. 决策

**选定技术栈：Electron**（主进程 + 沙箱渲染进程，经白名单 IPC 传递只读数据）。

落地形态：

| 组成 | 位置 |
|---|---|
| 主进程 | `src/viz/gui/main.js` |
| preload 桥 | `src/viz/gui/preload.js` |
| 渲染进程 | `src/viz/gui/renderer.js` + `renderer.html` + `renderer.css` |
| IPC 契约 | `src/viz/ipc-contract.js` |
| 快照构造 | `src/viz/gui-snapshot.js` |
| 启动命令 | `npm run viz:gui` |

## 2. 裁决输入（用户给出的四条）

| # | 输入 | 对选型的影响 |
|---|---|---|
| 1 | **不考虑依赖安装问题** | F-9（零依赖）/ F-10（CI 不装包）不再作为否决理由 |
| 2 | **「不直连进程」的保证强度不特别在意** | Electron 主进程的 `child_process` 能力不再是否决理由；P-3 从**能力边界**降级为**约定** |
| 3 | **自己用** | 「可分发 / 安装包」降为无用项；Tauri / Flutter 的跨平台分发优势贬值 |
| 4 | **需常驻实时监控 + UI 后续会持续扩展** | 排除纯静态（D-1 / D-1′ 无实时刷新）；使 D-2（`node:http`）的「图表库需自制」成为主要成本 |

## 3. 为什么是 Electron，而不是其他候选

完整候选对比见调研报告 §6.2–§6.4。此处只记**决定性**的理由。

| 候选 | 否决理由 |
|---|---|
| **纯静态 HTML/JS** | 无法实时刷新（输入 4），且无进程能力 |
| **`node:http` standalone（D-2）** | 能实时，但图表库需自制（输入 4）；UI 持续扩展成本高 |
| **Tauri** | 需要 Rust 工具链（本机 `rustup toolchain list` 为空，F-14）；无 npm 生态的现成 UI 组件 |
| **Langfuse / Phoenix / OpenLIT / Helicone / Opik** | 输入契约分别是 OTLP span / 代理拦截 / SDK，**没有一条读本地 JSON 事实源**；各需 ≥1 常驻服务 + 外部 DB |
| **Prometheus + Grafana** | 拉取式时间序列模型，无法表达「八态是维度」；需 2 个常驻守护进程；Grafana 为 AGPL-3.0 |
| **Netdata** | 重 C 守护进程 + 自带 DB；GPL-3.0 |
| **Uptime Kuma** | `engines.node = ">= 26.2.0"`，本机 Node v24.16.0 与 CI Node 22 **均不满足**（F-14/F-10） |
| **SigNoz** | ClickHouse 栈；许可证 GitHub 判定 `NOASSERTION` |
| **Beszel** | 需 Go 工具链（本机无 Go，F-14） |
| **Glances** | 字段是主机指标，与 `HEALTH_STATES` 无语义对应 |

Electron 满足全部四条输入：无新增常驻监控守护进程、无新增 `DATA_ROOT` 写路径、只读消费 V1 JSON、实时刷新开箱即用、UI 生态完备且后续扩展成本低。

## 4. 选型的代价与已落实的应对

| 代价 | 应对 | 落实位置 |
|---|---|---|
| **C-a** 突破 F-9 / F-10 → `package.json` 需加 `devDependencies` + lockfile，CI 需加 `npm ci` + 缓存 | **已获授权 U-R10 / U-R11**（2026-11-29，Build 轮） | `package.json`（`electron: ^45.5.0`）、`package-lock.json`、`.github/workflows/ci.yml`（`cache: 'npm'` + `npm ci`） |
| **C-b** P-3 从能力边界降级为约定 | 断言改写为：静态扫描 + 渲染进程安全基线 + IPC 白名单 | `tests/unit/viz-gui-security.test.js`（A-16 / A-25 / A-26） |
| **C-c** 派生子进程增加（renderer / GPU / utility） | 「常驻进程不变」改判为「`src/core/runtime-services.js` 的 `SERVICES` 仍为 4 项」 | `src/core/runtime-services.js` **未改动**（A-17） |
| **C-d** 必须设置渲染进程安全基线 | `contextIsolation: true` / `nodeIntegration: false` / `sandbox: true` | `src/viz/gui/main.js` 的 `webPreferences`（A-25） |
| **C-e** 沙箱 preload 无法 `require` 兄弟文件 | 契约经 `additionalArguments` 注入，契约仍**只声明一次** | `src/viz/ipc-contract.js` → `main.js` → `preload.js` |

## 5. 降级备选与切换条件

**降级备选：D-2（`node:http` standalone）。** 零新增依赖、零改既有文件，代价是图表库需自制。

**切换条件（满足任一即重新评估）：**

| # | 触发条件 | 说明 |
|---|---|---|
| S-1 | Electron 在目标机器上无法运行（缺 GPU / 缺运行时 / 受管环境禁 Electron） | 降级到 D-2 |
| S-2 | Electron 的常驻内存占用成为问题（实测 > 1.5 GB） | 降级到 D-2 |
| S-3 | 需要打包分发给他人 | 重新评估 Tauri（需先安装 Rust 工具链） |
| S-4 | `npm ci` 在 CI 上因 Electron 二进制下载超时而不稳定 | 保留 Electron 但将 GUI 断言移出 CI 主任务 |

**切换的代价**：D-2 保留同一份 `gui-snapshot.js` 与同一份 IPC 契约的等价物（HTTP 只读端点），**渲染层不变**。这是本次选型的关键设计收益：视图层与传输层解耦。

## 6. 本决策不改变的事

- **八态是维度不是等级** —— 不因换了 GUI 技术栈而降级。
- **「不直写状态」不降级** —— 只有 Electron 的「不直连进程」降级为约定。
- **不新建第二个监控守护进程** —— `SERVICES` 仍为 4 项。
- **不碰 `src/core/`** —— 本轮未修改 `src/core/` 的任何文件。

## 7. 2026-12-22 后续控制意图窗口（#84）

本节是后续增量，不改写上面的历史技术选型。V3 诊断窗口的 A-26 只读 IPC 保持不变；同一 Electron 主进程另建独立 sandbox/preload 小窗，仅读写 CU 屏幕焦点偏好。它新增唯一用户意图文件 `DATA_ROOT/preferences/cu-screen-policy.json`，不操作任务、派发、组件或运行结果。缺失/损坏时 fail-closed 为「绝不」。首个切片只证明本机偏好保存；Dot、Codex、receiver、Runner 的消费及受控 CU 动作门禁仍待接入和逐消费者验收。

---

## 相关文档

- `docs/research/M3_VISUALIZATION_STACK_COMPETITOR_RESEARCH_20261129.md`（候选对比与裁决留痕）
- `docs/architecture/PLAN_M3_VISUALIZATION_20261129.md` §0–§2（约束、候选、代价）
- `docs/architecture/HEALTH_AND_VISUALIZATION.md` §7（V3 的原始定位）
- `docs/governance/MAIN_CONTROLLER_BACKLOG.md` §3 BKL-007（需求来源）
