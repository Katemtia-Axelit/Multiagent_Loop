# MAL 模型配置标准（2026-12-24）

**状态：用户正式裁决，2026-12-24 起至少一个月有效（至 2027-01-24）。** 未发生重大模型/客户端改版或 Worker 更换，不重新争论、推翻本标准；日期届满只复核可用性及实际证据，不自动废止。来源：用户于 17:06 上传并指定的《模型配置调研报告_三档决策与执行模型(1).docx》（8 页，CursorBench 4.1）。用户裁决覆盖历史 Opus 5.5/Neon/Carbon 自动默认；既有真实模型记录不改。**17:13 用户明确修订：当前 Cursor 3.27 没有 GPT-6.1 Terra，原 E2/E1 均改用 GPT-6 Luna Max。17:16 用户再次修订：E2 改为 GPT-6.1 Sol Medium，E1 保持 GPT-6 Luna Max。** E3 为 Claude Sonnet 5.6 Low。不声称 Luna Max 具备 Terra Medium 的能力；待重大版本或 Worker 更新再考察 Terra，而非当月自动换回。仅管 Cursor Worker 的 Plan/Build、决策研究与可委派审查配置；不得据此修改用户选定的 Dot/Codex/Gemini 模型或权限。

## 决策与执行独立分档

| 档位 | 模型及推理 | 得分 | 平均成本/任务 | 用途 |
|---|---|---:|---:|---|
| D3 尖端 | GPT-6.2 Astra Max | 65.2% | $8.12 | 重大架构、跨层合同、长期阻塞、高风险或反复失败 |
| D2 日用 | Claude Opus 5.6 High | 61.0% | $3.25 | 常规 Plan、需求/跨模块方案、验收设计 |
| D1 经济 | GPT-6.2 Sol High | 53.0% | $1.06 | 明确规则下的轻量判断、审查、可快速复核的规划 |
| E3 高质量 | Claude Sonnet 5.6 Low | 48.5% | $0.72 | 常规复杂 Worker、跨文件实现、自主局部排查和真实回归 |
| E2 均衡任务 | GPT-6.1 Sol Medium（17:16 用户修订） | 41.4% | $0.69 | 完整 Spec、清晰模块且强约束；未知较多升 E3 |
| E1 经济任务 | GPT-6 Luna Max（17:16 保留） | 32.8% | $0.15 | 单文件、机械、低风险强约束、自动验收且可回滚 |

- D3/E3：重大架构、跨核心接口或多域高风险迁移；D2/E3：日常多文件或尚有局部未知；D2/E2：清晰中等模块，须进一步明确 Spec 与验收；D1/E2：既有明确契约的低风险实施；D1/E1（或确定性规则模板代替 Plan）：小型机械修改。E2 使用 GPT-6.1 Sol Medium，E1 使用 Luna Max；未知、多模块或较高返工代价时选择 E3，不因旧 Terra 得分误估替代模型。纯审查可配置 D1、D2 或 D3，Build 不适用。疑难先 D2，必要时 D3；失败/返工先校验契约根因，不让低档在错误假设上无限重试。不因网络、额度或 Runner 异常判模型能力下降。

- 非 Fast 默认；上下文以模型实际支持的最低足够档（272K/300K 或 default）为起点，只有证据说明必要才选 1M；报告没有给 5.6/Luna 客户端的上下文、Fast、Hook ID，不擅自假定。GPT-6.1 Sol Medium 现有 profile 支持 272K/1M、non-fast 配置，仍须验证真实 picker/Hook。

- GPT-6.3 Astra Max 67.7%/$11.36 仅极少数关键对照/升级候选；Luna XHigh 31.0%/$0.11、High/Medium、Haiku 等不进入当前默认；17:13 的 Luna Max 32.8%/$0.15 曾取代 Terra Medium/Low；17:16 用户将 E2 改为 GPT-6.1 Sol Medium 41.4%/$0.69，E1 保持 Luna Max。这不是禁用已在途模型或修改用户副控设置的授权。

- Plan 必须确定目标、接口、可变范围、不变量、验收与失败边界；Build 只执行审核后明确的合同，不自主修改目标。按责任、风险、未知项、影响范围和测试可判定性定档，不能按文件数单一阈值或全部一律顶配。冻结、里程碑、索引、需授权事项不自动派 Worker，已统筹子票继承主票，不增加调度税。

## 3.27.12 可派发验证边界

截至 2026-12-24 17:07 本机现役 Runner 的 `src/core/cursor-model-profile.js` 可确认 GPT-6.2 Astra Max、GPT-6.2 Sol High、GPT-6.1 Sol Medium 已列于支持表（Sol Medium 为 272K/1M、non-fast，仍须真实 picker/Hook 和具体任务读回；当前 controller-dispatch-task.js 的 HOOK_MODEL_PREFIX 未列 GPT-6.2 Astra、GPT-6.2 Sol、GPT-6.1 Sol，不能据 profile 表推断回调可派发）；Claude Opus 5.6、Claude Sonnet 5.6、GPT-6.1 Terra、GPT-6 Luna 未列入。用户已于17:13明确当前版本确无Terra，17:16将 E2 改为 GPT-6.1 Sol Medium，E1 保持 Luna Max。其余未列入仅证明适配表缺口，不证明服务端或客户端一定不可用。D2 的 Claude Opus 5.6 High、E3 的 Claude Sonnet 5.6 Low 和 E1 的 GPT-6 Luna Max 是正式目标配置，标为待能力验证，不能未经实际支持验证直接入 manifest；先用不干扰在途 Worker 的只读能力探测、真实 picker/参数/Hook 及现有 Runner 契约接线。若确实不可用，基于用户标准明确提出临时替代或版本适配，不静默降档/改品牌，不重新推翻现行用户标准。现役学习1243恢复执行，保持原绑定、模型和工作区；已准备但未提交的1441目标为 D3 GPT-6.2 Astra Max 与 E3 Claude Sonnet 5.6 Low；仅在真实可派发前据新标准调整，保存唯一任务与既有证据。

## 证据与校准

CursorBench 4.1 是报告先验，非本机成功率或实际订阅扣费；测量每验收 Issue 总成本（Plan/Build/审查/返工）、首次/最终验收、墙钟与净活动、人工介入、失败严重度、任务复杂度及实际配置/客户端版本。旧 trace 是假设生成与缺陷模式，少量难度匹配的对照在相同合同/权限/工具/环境下验证，不复跑所有历史、不用一次偶然成功推翻用户定下的基线、不以输出Token或步骤数替代成本和质量。记录模型或 Worker 重大改版变更的具体证据与受影响配置，才触发专项重新评价。


## 2026-12-24 本机 Hook 核验

本机 Cursor 可执行文件版本 3.27.12。只读检查已有 afterAgentResponse 元数据，不读取对话正文。现役任务保持原绑定。已有 picker 配置来自此前读取的菜单，不能单独证明模型服务可用。

| 档位 | 本机配置表 | 真实 Hook 证据 | 待验证 |
|---|---|---|---|
| D3 Astra 6.2 Max | 272K/1M、Max、非 Fast 可配置 | 3.27.12 有 `gpt-6.2-astra-medium` 16 条 | Max 完整标签与当前模型可用性 |
| D2 Opus 5.6 High | 未列入 | 3.27.12 有 `claude-opus-5-6-medium-fast` 6 条 | High 非 Fast、菜单参数与适配 |
| D1 Sol 6.2 High | 已列入 | 本次扫描未见目标系列标签 | High 非 Fast Hook |
| E3 Sonnet 5.6 Low | 未列入 | 本次扫描未见目标系列标签 | 菜单、参数、Hook |
| E2 Sol 6.1 Medium | 已列入 | 本次扫描未见目标系列标签 | Medium 非 Fast Hook |
| E1 Luna Max | 未列入 | 本次扫描未见目标系列标签 | 菜单、参数、Hook |

检查覆盖本机 477 个现存 responses.jsonl（单文件不超过 16 MB）；记录数不代表独立任务数或当前可用性。CLI 2026.08.04-aaa8809 的 `agent --list-models` 返回 Authentication required、exit 1。未登录、未发模型请求。当前 Hook 映射不含上述六个模型；不从其他推理档或 Fast 标签推导目标完整 ID。Plan 合同校验提前拒绝缺失的映射，防止先注册再在绑定时失败。待空槽后，通过实际 picker 参数及 Hook 读回验证目标组合，再维护映射；不变更在途 Worker。


### 17:39 用户补充的菜单证据

用户确认当前 picker 显示 GPT-6.2 Astra Max、Claude Sonnet 5.6 Low、Claude Opus 5.6 High、GPT-6.2 Sol High、GPT-6.1 Sol Medium、GPT-6 Luna Max；另外显示 Composer 2.5 Fast 和 GPT-6.3 Astra Max。Auto 与 MAX Mode 开关关闭。其余模型由用户主动取消勾选，保留现状。

标签证明菜单可见。上下文、各模型 Fast 控件及实际 Hook 完整 ID 仍需独立读回。现有选择器的 `OBSERVED_PICKER_LABELS` 保存这些目标标签，`inspectObservedModel` 可在执行槽真实释放且原工作区安全时读取 Edit 参数菜单。该方法不会选择模型或发送请求。不得用标签猜 Hook ID；首次真实任务的响应仍需与目标工作区、会话、代次和所选参数核对。当前 #1243 不切换。


### #1441 安全空槽操作清单

原始输入 `DOT_INFRA_1_2_DYNAMIC_WORKER_POOL_20261224_1441` 尚未注册，原 Plan 预览合同 SHA256 为 `B2009D3AD6C682168A5330FED21FBFD64DE12103D7E7F3DE4BC2DBB1123B859F`。输入文件 SHA256 `384A9BF5BE7747549C343BC903614104F02599E6D5A866D5E5E1EB664C747F74`，提示文件 SHA256 `341F054EA707C6366D549FEFA0243301D8360AFF7A64E3375B6794744176DA03`。原预览使用 Opus 5.5 High / Neon High，两个阶段均只读，Build 范围由原 `DERIVED_PLAN_V1` 派生，不能把旧预览当作 D3/E3 已准入。模型调整后重新预览同一 token，保留原输入及预览证据。

1. 等 #1243 原代次真实终态、独立审查和批次结算；确认无发送、接收、共享 UI 租约和在途写入。运行 `node src/core/runtime-quiescence-cli.js status` 与 `migration-plan` 读回，不以进程存在或 OPEN 代替任务结算。当前四服务均来自仓库；本次状态读回仅 relay 为 VERIFIED_LOADED_SOURCE_MATCH，watchdog、late-handoff、long-running 为 UNVERIFIED。
2. #142 更新 watchdog 的配额观察，#143 更新失效锁恢复，#144 更新额度历史抑制，#145 为治理文档，#146 为 CLI 前置模型映射检查。CLI 每次启动读取当前源码；常驻服务版本须在安全维护窗口经现有事务核验。先按现有运行手册执行 begin、transaction-prepare、pre-stop，满足证明后使用 stop-multiagent-runtime.ps1 -MaintenanceId 和 start-multiagent-runtime.ps1 -MaintenanceId；启动脚本在验证后恢复准入。读回四服务 PID、loaded_source_match 和 OPEN。若事务不通过保留记录，按正式恢复路径处理，不自行改锁或停止 Cursor。
3. 空槽及正确仓库窗口确认后，现有选择器可检查目标 Edit 菜单。以下是无发送的操作示例，执行会打开参数菜单，须在上述安全窗口使用。只读取实际菜单，不选模型或修改参数。

```powershell
@"
const {workspacePath}=require('./src/core/workspace-registry.js');
const {DATA_ROOT}=require('./src/core/paths.js');
const {PrimaryCursorCDPDriver}=require('./src/driver/cursor-primary-cdp-driver.js');
const {CursorModelProfileController}=require('./src/core/cursor-model-profile.js');
(async()=>{
 const d=new PrimaryCursorCDPDriver({workspace:workspacePath('multiagent-loop'),root:DATA_ROOT});
 try {
  d.osGuard();
  const c=new CursorModelProfileController(d);
  for(const model of ['GPT-6.2 Astra','Claude Sonnet 5.6'])
   console.log(JSON.stringify(await c.inspectObservedModel(model)));
 } finally {await d.close()}
})().catch(e=>{console.error(e.message);process.exitCode=1});
"@ | node
```

4. 根据真实菜单补现有 MODELS 的上下文、推理和 Fast 能力；使用实际 Hook 完整标签维护 HOOK_MODEL_PREFIX 或对应精确映射。现有 afterAgentResponse 已保存 model、workspace、conversation、generation 到 responses.jsonl，消费者要求预先配置的完整 ID 一致，不能自动将首个未知标签提升为可信映射。若无该组合的历史证据，不猜 ID；先确定受支持的实际取证路径，明确标示仍不可派发。
5. 映射与参数均有证据后，按正常验证合并，同 token 更新模型并运行 plan、prepare、preflight；仅在任务级准入通过且槽位仍释放时执行一次 run。首个真实响应核对完整 Hook、工作区、会话与代次。保持两阶段模块范围、32 文件 Build 上限及 #1/#2 独立验收。


## 首次 Hook 映射与阶段边界

现有 Runner 的模型配置检查与 Hook 身份检查分开执行。Plan 仅要求自身已有精确 Hook 映射，Build 的配置指纹随原绑定保留；进入 arm-build 时仍要求 Build 已有精确映射，并核对原配置。未映射的 Plan 仍拒绝派发，未映射的 Build 仍拒绝 arm。此修改不授权未知 Hook，也不自动切换运行版。

用户菜单截图证明目标标签可见，不能证明服务端 Hook ID、上下文或实际请求成功。现有 afterAgentResponse 保存实际 model、workspace、conversation、generation；消费者要求 model 精确匹配。选择器验证结果目前未作为任务级首次映射审批凭证持久化，因此不能将未知 Hook 自动提升为可信映射。

首次接入的候选方案是复用现有任务和接收链路，在真实业务阶段显式授权观察。提交前持久化精确任务与合同哈希、工作区、阶段、用户选型及实际 picker 参数读回；响应时只保留与该任务、会话、代次和阶段唯一匹配的原始模型标识及证据摘要。未知或不匹配保持拒绝，不发确认、不进入下一阶段。由原目标副控独立审查这组证据，显式记录审查回合和证据哈希后，才可将映射加入按客户端版本和完整配置限定的现有映射表，并通过现有接收入口重新核验同一事件。缺少参数读回、身份不唯一或发送结果未知时保持 UNKNOWN，不重发。该候选流程尚未实现；需要先确定首次观察授权及证据写入/审查入口的实现，再考虑真实业务首单。

## 首次 Hook 映射的实际入口

在真实 Plan 合同中显式设置 first_hook_observation 为包含 PlanReady、BuildComplete 的 JSON 数组。已知映射仍执行精确匹配。未知阶段只在原任务真实提交后保存候选，不发送唤醒。D3 使用常规配置。Sonnet 5.6 Low 可用 context 为 picker 表示保留实际选中的上下文，运行时必须从唯一参数菜单读回真实上下文、Low 和 Fast 状态。菜单不可验证时拒绝。

候选证据由现有 Hook 保存。收到 Dispatcher 系统事件后，原副控执行 node src/dispatch/controller-dispatch-task.js inspect-first-hook TOKEN PHASE CONVERSATION GENERATION，核对实际模型、picker 参数、原任务与证据。若 Hook 到达时证据尚未落盘，可用 notify-first-hook TOKEN PHASE CONVERSATION GENERATION 在证据就绪后发布一次。通知状态未知不得重发。

原目标副控完成独立审查后，使用 review-first-hook TOKEN PHASE CONVERSATION GENERATION THREAD TURN CANDIDATE_SHA256 CONTROLLER_CONFIRMED。此命令记录明确的副控审查回合和候选哈希，再通过现有接收器处理同一原事件。审查确认由绑定的副控负责，UUID 自身不构成审查证明。身份、模型家族及推理、实际菜单、原始响应、完整任务提示、Plan 产物或 Build 点击证据不匹配时拒绝。已经声明发送或发送结果未知的动作不得重放。原始记录保留。首次模型真实可用性仍需生产任务验证。

若审查已持久化但接收器尚未创建任何该阶段 claim，可由同一副控执行 continue-first-hook TOKEN PHASE CONVERSATION GENERATION THREAD REVIEW_TURN CONTROLLER_CONFIRMED。该入口重新核对全部原证据与审查回合，且只允许一次无 claim 恢复；已有 claim、证据变化或发送状态未知均停止。恢复不会重新提交 Plan 或点击 Build。
