# MAL 本地控制窗

用 `npm run viz:gui` 启动现有 Electron 前端及隔离的本机控制窗。该窗沿用 `cu-screen-policy-store` 的版本化原子配置；档位在下一次 Dispatcher 交接时读取，不改变正在运行的 Agent 或平台权限。关闭控制窗不会停止后台服务。

只开 MAL 控制窗且不抢当前焦点：

```powershell
Start-Process -WindowStyle Hidden -FilePath (Resolve-Path 'node_modules/electron/dist/electron.exe') -ArgumentList @('src/viz/gui/main.js', '--mal-control-panel-only')
```

该模式仅创建隔离控制窗，加载后使用 Electron `showInactive()`；不会创建主可视化窗，也不会启动、停止或重载服务。窗口可见性可单独检查，刷新仍只读。

状态区由本地只读 IPC 快照提供，不启动服务或守护进程：

- **代理**：从当前进程公开的 `HTTPS_PROXY` / `HTTP_PROXY` 配置解析实际端口。只有回环地址才做最长 500 ms 的 TCP 连接检查；这只证明本机监听，不证明进程身份或外网连通。外网状态没有带时间的代理专项证据时显示 `UNKNOWN`。
- **Dispatcher**：它是按需 CLI，不是常驻服务。显示入口文件可用性和最近本地 Dispatcher 记录的文件变动时间；不以没有常驻进程判离线，也不把本地记录当成收件或处理。
- **Runner**：显示正式 CLI 入口可用性、最新派发记录中的状态/时间，以及既有 Watchdog 健康记录。当前执行状态没有新鲜的权威证据时显示 `UNKNOWN`；陈旧 Watchdog 记录不会显示在线。
- **策略消费**：只有完整最终消息通过 L3 精确正文读回后，才会生成不含正文的本地消费索引，显示最近确认的策略版本、接收角色和时间。保存配置或工具接受不算消费确认。

控制窗内的“刷新”只重新读取当前本机状态。当前界面不会自动启动、停止、重启、派发、抢焦点或对外探测网络。窗口不开时可用同一适配器检查：

```powershell
node -e "require('./src/viz/gui/control-status.js').readControlStatus().then(s=>console.log(JSON.stringify(s,null,2)))"
```

创建 `task_handoff` 前可对 envelope 文件运行 `node src/dispatcher/dispatcher-cli.js preflight-task-route <ENVELOPE_JSON_PATH> [AUTHORIZED_PR_NUMBER]`。CLI 的 `ingest` 对 `task_handoff` 也执行同一注册路由和订阅 PR 检查；若检查失败不会写入 Dispatcher 消息。路由只接受已登记项目/任务前缀和当前明确授权的回执目标。
