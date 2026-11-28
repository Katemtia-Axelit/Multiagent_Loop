# 审计总结：智能体模块化开发体系与 Gemini 协作

审计日期：2026-11-20
状态：原始材料归档完成；历史来源仍有缺口；实现兼容性未完成审计。

## 一、来源关系
1. V0.1：Gemini 第一轮独立架构审查报告。
2. V0.2：Gemini 第二轮工程化审查报告。
3. V0.3：提交给 Gemini 的最终磋商材料，不是 Gemini 回答。
4. V1.0：最终裁决及正式协议；正文未明确作者元数据。
5. 217 行本机文档：AGENT_MODULAR_DEVELOPMENT_CONFIRMED_BASELINE_20261120.md，DISCUSSION BASELINE，不是生效政策。

## 二、已确认的架构成果
- Main Controller / Subcontroller / Cursor 三级职责；确定性控制面是基础设施，不是第四级智能体。
- Subcontroller 按架构治理复杂度按需启用，不按模块数量机械触发。
- 外部管理围绕里程碑授权；内部切片由 Cursor 在授权范围内自主组织，不自动新建外部任务。
- Recon → Contract Freeze → Autonomous Execution。
- 合同透明、实现黑盒化；契约四件套为 MMC、真实接口代码、冻结契约测试、必要 ADR。
- 聚合级单一写者；明确模块依赖方向、Common 边界和跨模块事务语义。
- Task Identity 与 Session Attempt 解耦；一个逻辑里程碑可跨多个物理会话，但这一点尚未证明被现有 Loop 原生支持。
- Contract Revision 采用追加式 R0..Rn 账本；修订前审计 Protected Paths，修订提交独立且可追溯。
- MILESTONE_STATE 放在工作区外；Stable Checkpoint 与 Recovery Snapshot 分离；禁止无前置检查的 git reset --hard。
- Liveness、Progress、Circuit Breaker 分离；避免高频轮询，允许长时间深度调试。
- 控制面在隔离 Worktree 中进行机械验收；Subcontroller 进行风险导向结构审查，不新增常驻 Reviewer Agent。

## 三、已被后续方案取代的旧建议
- Subcontroller 固定按模块数 >=3 启用 → 改为按治理复杂度启用。
- MMC 固定一页 → 改为零重复原则。
- 固定 2–4 个切片 → 改为 Cursor 自主切片。
- 脏工作区直接 git reset --hard → 改为先 Recovery Snapshot，再研判恢复。
- 仅靠 Prompt 保护测试 → 改为 Protected Paths、冻结 SHA 和独立验证。
- 单 Task 绑定单物理会话 → 改为 Task Identity 与 Attempt 分离。

## 四、217 行基线核实的现有 Controller Loop 约束
- 现行 Kernel 明确禁止 Cursor 内部 Subagent / multitask；与“Cursor 组织内部 Worker”的字面解释存在政策冲突。
- 现有 Runner 的 write_scope 是具体文件清单，最多 8 项；不是模块目录级自主写入授权。
- 现有正式任务以 TASK_TOKEN 关联派发和证据，Token 不可随意重用；多 Attempt 聚合需要外置映射或正式政策/Schema 变更。
- Handoff 由基础设施生成；中间审批请求不能手工伪造 Handoff。
- 当前 Watchdog 是观察型：60 秒检查周期、5 分钟无可证明进展告警；不会自动停止 Cursor 或恢复新 Attempt。
- 现有源码尚未证明外置 MILESTONE_STATE、Contract Revision Ledger、Recovery Snapshot、专用 Worktree 锁和隔离验收流水线已经实现。
- Git Worktree 是工作树隔离，不等于操作系统级安全沙箱。

## 五、尚未验证或需要裁决
- V1.0 所列 Dispatcher、Task State、Task Identity、Receipt、Collection、HandOff、Watchdog、Hooks、Relay、Reconciler 十项兼容性仍标记 UNVERIFIED。
- Class C 外部适配只是候选方案，尚未通过真实源码审计。
- N_stall 建议初值 3 轮，但试点止损条款另写连续 2 次无进展熔断；需定义计数单位。
- Recon/Freeze 的补查轮数与升级条件需统一。
- Recovery Snapshot 的“100% 完整”需要验证 ignored 文件、暂存/未暂存状态、LFS、子模块、外部资产等边界。
- Worktree 锁的崩溃恢复、PID 重用、陈旧锁回收尚未细化。
- 试点复杂度归一化、四维指标和自动采集字段尚未落地。
- AR03 真实试点未完成；V1.0 只能称 Pilot-Ready，不能称 Production-Validated。

## 六、缺失来源与范围
- 缺少被 Gemini V0.1 报告引用的原始提案《里程碑导向的模块化智能体开发架构（V0.1）》。
- 当前可见的四份原件和本机基线已归档；无法据此保证 Gemini 账号历史中的所有聊天、附件和中间产物均已导出。
- 不得将其他 Dify 比赛材料混入本架构归档。
