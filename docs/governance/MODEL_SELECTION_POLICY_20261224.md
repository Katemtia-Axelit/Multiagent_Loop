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
