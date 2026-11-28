# M1.5 SVG 资产注册器独立审查及继续开发阻塞记录（2026-10-12）

## 已验证链路
- R Token: LT_M1_5F_ART_REGISTRY_RELIABILITY_REPAIR_20261012_R。
- 事件 2026-10-12T10-27-16-474Z_44720_75855204 已进入 events/sent；原 inflight 路径不再存在。
- 原始 Collection 绑定 conversation fe201b8e-9032-47b2-ac5f-fb1e36eab07b、generation 1b0771a9-e796-41e4-8612-c8ea21ff85fb，最后一行 Token 严格正确；0 内部子代理。
- R 正式 Controller Review NEEDS_FOLLOWUP，Batch resolution COMPLETED_WITH_FOLLOWUP。工具轨迹 107 次，违反 55 次上限；项目 Write 仅授权五文件，其他 Write 在系统 TEMP。
- Controller 独立复测：art-asset-registry.test.js 60/60 PASS、check/list exit0、四项 JS node --check exit0、真实 TEMP Factory A–G 7/7 PASS、Chromium 八学科卡面及多抽/进度等默认 computedStyle 有无生成 CSS 一致，未触发资源网络请求。
- Batch LEARNING_TOOL_M1_CORE_LOOP_20261011 OPEN，18/18 已结算，unresolved=0；诊断器唯一旧 finding 在 N（COLLECTION_WITHOUT_RECEIPT），已知历史事实，严禁补造或重派 N。

## R 未通过的强制安全条件（2026-10-12 独立 TEMP 复现）
在系统 TEMP 复制正式 scripts/art-asset-registry.js、art-manifest.json，建立 theme-math SVG 测试，不修改生产资产。
1. 合法 svg 根 + viewBox，但含 `onload="alert(1)"`：check_exit=0、build_exit=0、危险资源 URL 被写入，原 CSS 被覆盖；**不符合安全约束**。
2. SVG 含 `<script>alert(1)</script>`：check_exit=0、build_exit=0；未输出此 URL，但**仍覆盖原有 CSS**；不符合 fail-closed。
3. SVG 含 `<style>@import url(https://example.invalid/remote.css)</style>`：check_exit=0、build_exit=0、危险资源 URL 被写入；**不符合安全约束**。
因此不得宣称 SVG 安全校验完成，不应从不受信任来源直接把 SVG 投入正式资产目录后运行 build。此前 60/60 合成测试不能替代上述真实恶意样本。

## 下一唯一任务 S
- Token: LT_M1_5G_SVG_SECURITY_FAIL_CLOSED_20261012_S。
- 已写入 Envelope: `envelopes/LT_M1_5G_SVG_SECURITY_FAIL_CLOSED_20261012_S.json`，SHA256 `506EAE9C043192CEBE1F8156299AE751A3A6CF56CA32D1AB18A8D096DB20B81D`。
- **尚未在 Batch 登记，也未调用 Runner preflight/send**：标准 `batch-supervisor.js add` 的远程工具调用被 OpenAI 工具安全检查明确拒绝；请保留拒绝记录，不要改换工具或命令绕过同一拒绝，也不要直接编辑 Ledger。
- 只读 `controller-lifecycle-inspect.js task` 确认阶段 `ENVELOPE_NOT_IN_BATCH`、task/state/journal/dispatch/collection/review 全部 absent，`no_retry=true`。外部安全允许的正常工作流程恢复之前，不能视为自动化开发已继续。
- 新的安全修复须处理 on*、style/@import/外链资源、script/foreignObject、SVG 解析白名单、各父目录 symlink 和 fail-closed；真实 TEMP 回归须 check/build 非零并保留 CSS，保持 60/60、Factory A–G 7/7 和八主题默认回退。
- 不要重派 R。可在后续获得独立且被允许的新授权流程后继续工作，但本记录本身不授权对被拒绝的同一操作进行替代执行。

## 面向美术对话的当前交付限制
已存在 `static/assets/art-manifest.json`、`scripts/art-asset-registry.js`、`static/assets/art-overrides.css`，但 SVG 校验链路**尚未验收**。画师可以设计、绘制、审核视觉资源，不应把未经安全审核的 SVG 当成已经被正式前端安全接纳，也不能把本记录当作最终美术绘制交付报告。
