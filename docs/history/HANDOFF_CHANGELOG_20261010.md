# 跨代交接变更记录 — 2026-10-10

> **2026-11-13 historical-only notice:** This changelog records a past migration and its historical paths. It is not a current policy, continuity source or reading path. Any `handoff/` references below are historical migration records only, not instructions; CCGS must not access that directory. Current supersession and navigation are maintained in `knowledge/HISTORY_INDEX.md`.

## 交接边界及核验

本次交接没有派 Cursor 新任务、没有重启任何进程、没有修改 Obsidian、生产SQLite/配置、Hook或真实任务数据。访问Desktop Commander设备Online并ping成功。核验Controller根目录历代9个主要文件存在、读取统一入口/旧delta/手册/Kernel/结构化状态的关键章节和索引，检查产品docs目录、最新运行报告和Batch ledger。未逐字遍历全部6万字历史资料，应继续按需参考，切忌宣称每字均已审计。

实机 2026-10-10 11:54–55+08：原Cursor GUI PID19312，CDP 127.0.0.1:41383 owner19312；Edge Bridge mode visible-extension、Relay/Watcher运行、heartbeat FRESH、pending=0/inflight=0；Remote ping通过。定时任务LastTaskResult为267009即运行中快照，需下次复核终态。Git HEAD f611116bb7c7899e71087fccaca084f2b378111e；HEAD提交实际时间10月8日14:54+08，旧8dce...只是先前未刷新历史。tracked modified共有5项，不动Git工作区。

新发现新文件 tests/characterize/test_m4_agent_prompts_contract.py 创建于10月10日11:47+08，SHA ED73FF2E52791A63C543D0C3C7D98B9545BDB6811E4B279C246E76388A21C0AD，Git untracked，不归功于先前03:15失败的Agent。交接时通过项目自带 .venv/Scripts/python.exe -B -m unittest discover -s tests/characterize -p test_m4_agent_prompts_contract.py -v，三项全部ok，Ran 3 tests in 5.066s，TEST_EXIT=0；第一次系统python为WindowsApps占位程序返回9009（非代码测试失败）。尚无正式 Controller review ACCEPTED。

## 本次新建、更新的文件

1. SUCCESSOR_DELTA_20261010.md：本任详细历史增量（成果、未完成、事故/误判、用户新偏好、当前环境、最优先任务），新增测试3/3结果以末尾补记为准。
2. NEXT_CONTROLLER_INIT_20261010.md：下一任可直接复制的初始化提示词。
3. HANDOFF_CHANGELOG_20261010.md：本文。旧HANDOFF_CHANGELOG_20261008.md不删不覆盖。
4. START_HERE_CONTROLLER.md：在历史内容前添加当前权威导读及准确读档顺序。
5. TAKEOVER_STATE.json：保留所有旧字段与schema，新添latest_successor_handoff_20261010并纠正current_delta、current_git_head与重要动态描述。更新前有文件备份并回读确认。
6. CONTROLLER_SUCCESSOR_MANUAL.md或CONTROLLER_KERNEL.md：追加最新长期工作原则：普通可逆代码允许直接生产工作树最小改动，反对过度工程化，实际结果优先；仍保留数据保护和幂等。
7. 产品docs/CURRENT_PROJECT_STATE.md：补现已出现M4测试文件和合成测试实际通过，但仍未正式Review或完成整个Factory等价。
8. Controller README及产品docs/README如更新：只改导航链接。所有源历史文档保持可查。

## 重大旧事实纠正

- 旧2026-10-08 Bridge“尚无编辑器或未完成真实送达”的结论是历史；现已在用户聊天多次实际自动收到Controller READY通知、sent归档可查。隐藏标签页偶发STALE可恢复，不能说持续故障。
- 原Cursor GUI + CDP41383 + Claude Opus5.5 Medium为生产路径，隔离A/B和Cursor CLI为废弃/历史试验。
- 旧M4 Ask“未派发”已过时；实际有Handoff/Collection/NEEDS_FOLLOWUP。B在03:15五次Write(path,contents)被拒、无测试，不能把仅有Handoff当ACCEPTED。
- Hook原代码直接离线6/6检验支持file_path/content与path/contents；实际preToolUse stdin未观察到，早先推断“guard不支持path”错误。真实production hook始终原SHA，受控观察器只在Controller生成代码且离线49/49通过。用户虽授权“开始”，准备命令被远程安全检查拒绝；没有安装、备份、回滚任务或捕获。
- 10月10日11:47后突然存在此前缺失的M4 unittest，已经3/3在synthetic sandbox PASS。但作者未知、Git未跟踪、未Controller最终ACCEPTED。先验证并轻量集成，再考虑根因诊断。
- Factory已是默认入口，Legacy可回退；旧产品CURRENT_PROJECT_STATE的10月4日Legacy默认表格是历史。M2/M5全量36/36等价仍未正式通过。
- 用户最新明确不满前任过度工程化，今后在已授权可逆变更范围内优先直接做代码/测试、最小备份或Git、快速验证，不继续无休止为小功能建立诊断器、状态机、繁复审批。真正不可逆数据/不明Cursor提交/工具安全检查限制仍不得越界。

## 当前待办及缺口

总 Batch LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008仍OPEN，原8条中M1 Plan NEEDS_FOLLOWUP、M4两个 NEEDS_FOLLOWUP；新文件3/3 PASS不代表这三条自动关闭。M2/M5完整验收另待补。没有新的Cursor任务派发，也没有手动清空已送达的events。
Remote DC掉线后的真实一键恢复还未独立证明；最新结果只是活连接Online。Event heartbeat当次FRESH，不保证永久新鲜。
归属不明的untracked M4测试需由继任者确认是否别的Controller或用户任务写入，独立审查和合适Git管理。产品保护路径src/notes、data/task_publisher.db*、config/config.json严禁擅改。所有动态状态在接管时再次查看。


## 2026-10-10 文档去噪与继任入口规范化（后续独立整理）

本轮按用户授权进行**仅文档层**可回滚整理：`START_HERE_CONTROLLER.md` 从原 90 行历史流水账改为 35 行稳定入口；原版完整保存至 `handoff/archive/START_HERE_CONTROLLER.before_normalization_20261010.md`，复制时 SHA256 双方一致（C42B0280ABBD1C3BCB8BD51227758B4D64434E49892D19ABBF68D9C533CF8002）。

新增 `handoff/CURRENT_STATE.md`（带时间戳的当前状态摘要）、`handoff/ENGINEERING_LESSONS.md`（可复用经验）、`handoff/HISTORY_INDEX.md`（旧资料与证据索引）。`NEXT_CONTROLLER_INIT_20261010.md` 改为精简版，原文保存于 `handoff/archive/NEXT_CONTROLLER_INIT_20261010.before_normalization.md`，复制 SHA256 一致（DA1E63128975828CDABF8E3FECCD8883EAAE77CEFAF87C623F2FC9932BC7D654）。

**没有**迁移、删除或修改运行时代码、Browser/Cursor Profile、真实学习工具代码和数据、hooks、安全规则、开放 Batch 或任何 tasks/reviews/collections/state/events/ledger。旧增量、Runbook、完整手册均保留原路径；下一任以新统一入口读热知识，历史按需检索。此条是交接后的文档维护记录，不是任何产品任务的验收或 Batch closure。

## 2026-10-10 12:22+08 Controller 目录系统整理与最新版完整继任文档

本轮额外完成：根目录分类清单 `handoff/ROOT_INVENTORY_20261010.json`（归档后 167 个文件、21 个子目录）及归档前快照 `handoff/ROOT_INVENTORY_BEFORE_MOVES_20261010.json`（174/21）；筛选出 6 份 2026-10-07 旧脚本备份与 1 份 orphaned `.tmp`，根目录直接源码/文档文本未查出引用，**迁移不是删除**，7 项均在 `handoff/archive/source-and-temp-20261010/` 并已重新计算 SHA256 一致，完整原路径和还原信息见 `handoff/ARCHIVE_MOVES_20261010.json`。仍被交接脚本引用的 `TAKEOVER_STATE.before_successor_20261010.json` 特意保留原路径。

生成单一综合主交接：`handoff/SUCCESSOR_HANDOFF_20261010.md`（整合上一任完整交接 + 本次只读实机核对 + 目录分类规则），并在 `START_HERE_CONTROLLER.md` 和 `NEXT_CONTROLLER_INIT_20261010.md` 设明确入口，编辑前原版备份在 `handoff/archive/`。未修改旧 DELTA、正式 Task/Review/ledger、生产 Hook 或学习工具代码。

本轮新事实：原主 CDP 127.0.0.1:41383 监听，Relay/Watcher 正运行但 Edge 最新一次心跳 STALE，0 pending / 0 inflight；Factory Batch 依然 OPEN，M4 B Review NEEDS_FOLLOWUP；测试文件 SHA 未变、仍 untracked；学习工具 Git status --short 当前 108 行（包括多项未知归属文件）。**没有重新执行产品 M4 测试或进行新 ACCEPTED 审查**。默认切忌无依据清理这些内容。
