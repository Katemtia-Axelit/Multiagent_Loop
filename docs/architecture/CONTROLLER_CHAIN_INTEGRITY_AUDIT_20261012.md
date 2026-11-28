# Cursor–ChatGPT Controller 链路完整性复查报告（2026-10-12）

## 结论

**任务 N、O 均已经完成独立审查和 Batch 结算。O 的派发至收集链路已经修复并验证完整；N 保留历史无 Receipt 审计异常。**

Batch `LEARNING_TOOL_M1_CORE_LOOP_20261011`：OPEN、15 条任务、unresolved=0。唯一结构异常为既有 N `COLLECTION_WITHOUT_RECEIPT`，N 已标为 `COMPLETED_WITH_FOLLOWUP`，禁止重发旧 Token。

## 本次 O 链路实证

任务 `LT_M1_5C_COMPLETE_VISUAL_CSS_PORTS_20261012_O`：

1. JSON Envelope 存在，SHA256 `677C17439C808640BAB45F31DDDEA459C806EE2E219E50CDF72A264348012206`，任务在 Batch 登记唯一。
2. 固定 Runner 的 validate/preflight 已通过；PrimaryCursorCDPDriver 检验原主 Profile、正确模型与空 Composer。唯一提交 Journal `CONFIRMED`、`CURSOR_USER_TRANSCRIPT_CONFIRMED`。未进行二次 send。
3. 原始完整 User Transcript 与 Envelope Prompt 规范化后全内容匹配，Conversation 为 `26ee3f39-4ecd-4143-9a53-186a600a608a`。
4. 真正最终回复包含严格尾行 Token，Generation 为 `3c42e3cb-9bea-4148-8b82-e0e5edeb62b0`；历史 Handoff 文件存在且 Collection 引用的 SHA256 与文件匹配。
5. Cursor 总计 22 次工具调用，零内部子代理；Write/Edit 工具目标为授权的 `src/index.html` 和系统 `%TEMP%/m1_5c_seam_probe.js`。
6. Watcher 生成 Collection，状态 `CONTROLLER_READY`，Collection SHA256 `3AFEF2E624D8C27B952A27377C23394200D7FEB9ACD23A9A21E1741A9122A858`；独立 Review `NEEDS_FOLLOWUP` 并结算 `COMPLETED_WITH_FOLLOWUP`。生命周期 `BATCH_RESOLVED`、`findings=[]`。

## 发现与修复的直接阻断原因

固定 `cursor-primary-task-runner.js` 生成的 O Dispatch Receipt 缺少 `verified_mode` 字段，但 `controller-loop.js` 的 collect 强制要求 `requested_mode===envelope.mode` 及 `verified_mode===envelope.mode`。首次自动 Collection 因此拒绝并写入 `DISPATCH_EVIDENCE_MISMATCH`。

修复方法：
- Runner 新增 `buildReceipt(e,j,digest,journalPath)`，仅对 `CONFIRMED`、确切 User Transcript 和匹配 Token/ID/模式的 Journal 构造 Receipt；写入 `requested_mode:e.mode` 和 `verified_mode:j.requested_mode`，不得根据没有证明的 UI 结果宣称成功。
- 扩充固定 Runner 合成合同回归测试至 38 项，涵盖回执字段及错误模式、错误 Token、未确认 Journal 的拒绝；`node --check` exit 0、38/38 合成 PASS、原派发核心 47/47 PASS、late handoff 单测 PASS。
- O 的**原始回执**备份路径：`dispatches/audit/LT_M1_5C_COMPLETE_VISUAL_CSS_PORTS_20261012_O.pre_verified_mode_reconciliation.json`，原 SHA256 `13C3D2814CCBDE23D1E524CF1061EBED63742A6AADAF91324EAE1067E28C3C04`。原始 Journal/Transcript 未改。
- 经证据核验后，仅补录原 Receipt 的 `verified_mode: "Agent"`；修复后回执 SHA256 `A6CFFCF946ED39455DBB2CD2984F637CE1B0032D69566753E721FC840C8CA17A`。Watcher 随后自动完成 Collection，无重发 Cursor。

## 独立功能复测及遗留产品问题

- 独立使用隔离临时 Factory 运行 `tests/e2e/factory-realpage-safe.spec.js`（`playwright.factory-safe.config.js`）：A–G **7/7 PASS**，exit 0。包括卡牌抽取、计时开始暂停恢复、完成/反馈/关怀弹窗、弃置流程。
- 独立浏览器计算样式对照 M1.5C 加入前后，证实**默认视觉并不完全相同**：数学主题卡片 `::after` 原为白色 0.06 sheen，现为蓝色 0.07；`.gacha-multi-item::before` 原为 `content:none`、透明背景，现无素材也产生 22px 的非透明占位装饰。故 Review 为 `NEEDS_FOLLOWUP`；不得称美术接入口全部产品验收完成。需要后继新 Token 修复零素材回退及真实 SVG 绑定。
- `static/assets/` 仍未正式提供美术资产；面向绘画对话的最终完成报告**尚未交付**。M1.5A 设计合同与 M1.5B/C 代码不等于已完成美术资源交付。

## 自动唤醒、状态与归档

Relay/Watcher/Late Handoff Watcher 均运行，Edge 目标页心跳 `FRESH`；pending=0，inflight=0。
O 的旧 `TASK_CONTROLLER_READY` 事件 `2026-10-12T06-50-46-168Z_6248_429d7c94` 在 Review/结算后移入 `events/stale/`，SHA256 `E50D6410B138FB78662651D231C2EFFAD1E32CBB2DB164C79C665ECCE9FDA472`，原始证据保留，避免再次唤醒。

## 未来 Controller 操作规则

1. 新任务只创建 `envelopes/<NEW_TOKEN>.json`，按 Batch add → fixed Runner validate/preflight → send **一次** → Collection → 独立 Review → resolve 进行。
2. `dispatches` 必须有 `requested_mode` 和 `verified_mode`，均必须与已验证的 Agent 合同一致；新增更改时需要保持上游生产者与下游消费者的合成合同测试。
3. `SUBMITTING` 后故障不自动重试；已结算 N 和 O 均禁止重新派发。
4. 美术资源接口仍需要修复默认样式差异、实现显式资源映射和出具交付绘画对话的完整契约报告。不要把连接恢复等同于产品最终验收。
