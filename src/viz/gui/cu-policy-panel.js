'use strict';

(function () {
  const slider = document.getElementById('policy');
  const status = document.getElementById('status');
  const refresh = document.getElementById('refresh');
  const proxyStatus = document.getElementById('proxy-status');
  const dispatcherStatus = document.getElementById('dispatcher-status');
  const runnerStatus = document.getElementById('runner-status');
  const consumptionStatus = document.getElementById('consumption-status');
  const observedAt = document.getElementById('observed-at');
  const serviceList = document.getElementById('runtime-services');
  const eventCount = document.getElementById('event-count');
  const eventList = document.getElementById('event-list');
  const runSummaries = document.getElementById('run-summaries');
  const queueList = document.getElementById('queue-list');
  const queueCount = document.getElementById('queue-count');
  const filters = {
    task: document.getElementById('filter-task'),
    phase: document.getElementById('filter-phase'),
    status: document.getElementById('filter-status'),
    source: document.getElementById('filter-source'),
    timeFrom: document.getElementById('filter-time-from'),
    timeTo: document.getElementById('filter-time-to'),
    run: document.getElementById('filter-run')
  };
  let recentEvents = [];
  let selectedRunId = '';
  let preference = null;
  let busy = false;

  function show(message, kind) {
    status.textContent = message;
    status.dataset.kind = kind || 'normal';
  }

  function indexFor(mode) {
    const index = preference.options.findIndex((item) => item.value === mode);
    return index < 0 ? 0 : index;
  }

  function render(value) {
    preference = value;
    const usable = value.status === 'UNSET' || value.status === 'READY';
    slider.disabled = !usable || busy;
    slider.value = String(indexFor(value.mode));
    const label = value.options[Number(slider.value)]?.label || '绝不';
    slider.setAttribute('aria-valuetext', value.mode ? label : '未选择，按绝不处理');
    if (value.status === 'UNSET') {
      show('未选择；当前按“绝不”处理。尚未写入或发送给 Agent。', 'warning');
    } else if (value.status === 'READY') {
      show('已保存本机版本 v' + value.revision + '（' + label + '）；后续 Dispatcher 交接读取此版。');
    } else {
      show('策略文件不可读或无效；当前按“绝不”处理。修复前不会保存新值。', 'warning');
    }
  }

  async function load() {
    try {
      render(await window.cuPolicy.read());
    } catch {
      slider.disabled = true;
      show('读取失败；当前按“绝不”处理。没有 Agent 生效回执。', 'warning');
    }
  }

  function time(value) {
    if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return '无可用时间';
    return new Date(value).toLocaleString();
  }

  function matchesFilter(value, needle) {
    return !needle || String(value || '').toLocaleLowerCase().includes(needle.toLocaleLowerCase());
  }

  function duration(value) {
    if (!Number.isFinite(value) || value < 0) return 'UNKNOWN';
    const seconds = Math.floor(value / 1000);
    return Math.floor(seconds / 60) + '分' + (seconds % 60) + '秒';
  }

  function renderRuns(snapshot) {
    runSummaries.replaceChildren();
    if (!Array.isArray(snapshot?.projects) || !snapshot.projects.length) {
      const p = document.createElement('p'); p.textContent = 'UNKNOWN：没有可绑定的项目记录。';
      runSummaries.appendChild(p); return;
    }
    for (const run of snapshot.projects) {
      const card = document.createElement('article');
      const title = document.createElement('h3'); title.textContent = run.project;
      card.appendChild(title);
      const line = text => { const p = document.createElement('p'); p.textContent = text; card.appendChild(p); };
      line('任务 ' + (run.task_id || 'UNKNOWN') + '；Run ' + (run.run_id || '未记录') +
        (run.task_token ? '；token ' + run.task_token : ''));
      line('Worker ' + (run.worker_id || 'UNKNOWN') + '；租约 ' + (run.lease_state || 'UNKNOWN'));
      line('阶段 ' + (run.phase || 'UNKNOWN') + '；最近动作 ' + (run.latest_action || 'UNKNOWN') +
        ' / ' + time(run.observed_at) + '；' + (run.freshness || 'UNKNOWN'));
      line('Agent 证据：Dot ' + (run.agents?.dot || 'UNKNOWN') + '；Codex ' +
        (run.agents?.codex || 'UNKNOWN') + '；Worker ' + (run.agents?.worker || 'UNKNOWN') +
        '。历史回执不证明当前活跃。');
      if (run.expected_models || run.actual_models) {
        line('Plan 模型：预期 ' + (run.expected_models?.plan || 'UNKNOWN') +
          '；实际回调 ' + (run.actual_models?.plan || 'UNKNOWN'));
        line('Build 模型：预期 ' + (run.expected_models?.build || 'UNKNOWN') +
          '；提交前选择 ' + (run.actual_models?.build_selected_before_submit || 'UNKNOWN') +
          '；实际回调 ' + (run.actual_models?.build || 'UNKNOWN'));
      }
      if (run.timing) {
        const t = run.timing;
        line('采样跨度 ' + duration(t.observed_span_ms) + '；连续活动可证下限 0秒，可能上限 ' +
          duration(t.possible_activity_upper_ms) + '（仅观测跨度）');
        line('采样窗口：活动 ' + duration(t.activity_window_ms) + '；问题 ' +
          duration(t.question_window_ms) + '；网络 ' + duration(t.network_window_ms) +
          '；未分类 ' + duration(t.unclassified_ms) + '。窗口不代表持续时长。');
        for (const phase of t.phase_windows || [])
          line((phase.phase || 'UNKNOWN') + ' 采样：' + duration(phase.observed_span_ms) +
            '；活动窗口 ' + duration(phase.activity_window_ms) + '；问题窗口 ' +
            duration(phase.question_window_ms) + '；网络窗口 ' + duration(phase.network_window_ms) +
            '；未分类 ' + duration(phase.unclassified_ms));
        for (const h of t.handoff_observations || [])
          line('交接 ' + (h.phase || 'UNKNOWN') + '：' + duration(h.elapsed_ms) + ' / ' + time(h.at));
      }
      line('来源 ' + (run.source || 'UNKNOWN') + '；采样 ' + time(run.sample_observed_at || run.observed_at));
      runSummaries.appendChild(card);
    }
  }

  function renderEvents(snapshot) {
    const items = Array.isArray(snapshot?.items) ? snapshot.items : [];
    recentEvents = items;
    const task = filters.task.value.trim();
    const phase = filters.phase.value.trim();
    const state = filters.status.value.trim();
    const source = filters.source.value.trim();
    const run = selectedRunId;
    const timeFrom = filters.timeFrom.value ? Date.parse(filters.timeFrom.value) : null;
    const timeTo = filters.timeTo.value ? Date.parse(filters.timeTo.value) : null;
    const shown = items.filter((item) =>
      matchesFilter(item.task_id + ' ' + item.task_token, task) &&
      (!run || item.run_id === run) &&
      matchesFilter(item.phase, phase) &&
      matchesFilter(item.status + ' ' + item.error_code + ' ' + item.event_type, state) &&
      matchesFilter(item.source, source) &&
      (timeFrom === null || (Number.isFinite(Date.parse(item.at || '')) && Date.parse(item.at) >= timeFrom)) &&
      (timeTo === null || (Number.isFinite(Date.parse(item.at || '')) && Date.parse(item.at) <= timeTo)));
    eventCount.textContent = snapshot?.state === 'OBSERVED'
      ? '显示 ' + shown.length + ' / ' + snapshot.count + ' 条；读取 ' + time(snapshot.observed_at)
      : 'UNKNOWN (' + (snapshot?.reason || '没有可用结构化记录') + ')';
    eventList.replaceChildren();
    if (!shown.length) {
      const empty = document.createElement('li');
      empty.textContent = items.length ? '没有符合筛选条件的记录。' : 'UNKNOWN：没有可用结构化记录。';
      eventList.appendChild(empty);
      return;
    }
    for (const item of shown) {
      const entry = document.createElement('li');
      const primary = document.createElement('div'); primary.className = 'event-primary';
      const stamp = document.createElement('span'); stamp.textContent = time(item.at);
      const taskId = document.createElement('strong'); taskId.textContent = item.task_id || item.task_token || '无任务标识';
      const stateText = document.createElement('span'); stateText.textContent = item.status || 'UNKNOWN';
      primary.append(stamp, taskId, stateText);
      const metadata = document.createElement('div'); metadata.className = 'event-meta';
      const parts = [item.phase || 'UNKNOWN', item.source || 'UNKNOWN', item.event_type || null,
        item.error_code ? '错误码 ' + item.error_code : null,
        item.sample_interval_ms ? '采样间隔 ' + Math.round(item.sample_interval_ms / 1000) + ' 秒' : null,
        item.receiver_stage ? '接收阶段 ' + item.receiver_stage : null,
        item.composer_diagnostics?.composer_value_state
          ? '输入框状态 ' + item.composer_diagnostics.composer_value_state : null,
        Number.isInteger(item.composer_diagnostics?.composer_value_length)
          ? '输入框字符数 ' + item.composer_diagnostics.composer_value_length : null,
        item.conversation_id ? '会话 ' + item.conversation_id.slice(0, 8) : null,
        item.generation_id ? '代次 ' + item.generation_id.slice(0, 8) : null,
        item.transport_diagnostics ? '传输 ' + item.transport_diagnostics.stage + ' ' +
          item.transport_diagnostics.attempts.map(a => a.category +
            (Number.isInteger(a.exit_code) ? ' exit=' + a.exit_code : '') +
            (Number.isInteger(a.elapsed_ms) ? ' ' + a.elapsed_ms + 'ms' : '')).join(' → ') : null,
        item.run_id ? 'Run ' + item.run_id : null,
        item.freshness ? '时效 ' + item.freshness : null,
        item.evidence_kind ? '证据 ' + item.evidence_kind : null,
        item.issue_ref?.url ? 'Issue ' + item.issue_ref.url : null,
        item.reference ? '记录 ' + item.reference : null].filter(Boolean);
      metadata.textContent = parts.join(' · ');
      entry.append(primary, metadata);
      eventList.appendChild(entry);
    }
  }

  function filterToQueueRow(item) {
    const task = item.task_token || item.task_id || '';
    selectedRunId = item.run_id || '';
    filters.task.value = task;
    if (filters.run) filters.run.value = selectedRunId;
    renderEvents({ state: recentEvents.length ? 'OBSERVED' : 'UNKNOWN', count: recentEvents.length,
      observed_at: null, items: recentEvents });
  }

  function renderQueue(snapshot) {
    if (!queueList || !queueCount) return;
    queueList.replaceChildren();
    const items = Array.isArray(snapshot?.items) ? snapshot.items : [];
    queueCount.textContent = snapshot?.state === 'OBSERVED'
      ? '显示 ' + items.length + ' 条；读取 ' + time(snapshot.observed_at)
      : 'UNKNOWN (' + (snapshot?.reason || '没有可用结构化记录') + ')';
    if (!items.length) {
      const p = document.createElement('p');
      p.textContent = 'UNKNOWN：没有可用队列记录。';
      queueList.appendChild(p);
      return;
    }
    for (const item of items) {
      const card = document.createElement('article');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'queue-row';
      button.addEventListener('click', () => filterToQueueRow(item));
      const title = document.createElement('h3');
      title.textContent = (item.task_id || item.task_token || '任务 UNKNOWN') +
        ' · ' + (item.queue_bucket || 'UNKNOWN') + ' · ' + (item.evidence_kind || 'UNKNOWN');
      button.appendChild(title);
      const line = text => { const p = document.createElement('p'); p.textContent = text; button.appendChild(p); };
      line('项目 ' + (item.project || 'UNKNOWN') + '；token ' + (item.task_token || 'UNKNOWN') +
        '；Run ' + (item.run_id || 'UNKNOWN') + '；Worker ' + (item.worker_id || 'UNKNOWN'));
      line('状态 ' + (item.status || 'UNKNOWN') + '（阶段 ' + (item.phase || 'UNKNOWN') + '）' +
        '；来源时间 ' + time(item.source_at) + '；时效 ' + (item.freshness || 'UNKNOWN') +
        '；来源 ' + (item.source || 'UNKNOWN'));
      line('下一次触发 ' + (item.next_run?.state === 'EVIDENCED'
        ? time(item.next_run.at) + '（' + item.next_run.source + '）'
        : 'UNKNOWN (' + (item.next_run?.reason || '无证据') + ')'));
      line('最近协作事件 ' + (item.latest_event_ref
        ? time(item.latest_event_ref.at) + ' · ' + item.latest_event_ref.status +
          ' · ' + item.latest_event_ref.reference
        : 'UNKNOWN（没有可关联事件）'));
      card.appendChild(button);
      if (item.issue_ref?.url) {
        const link = document.createElement('p');
        link.className = 'queue-link';
        const anchor = document.createElement('a');
        anchor.href = item.issue_ref.url;
        anchor.textContent = item.issue_ref.url;
        link.appendChild(anchor);
        card.appendChild(link);
      } else {
        const none = document.createElement('p');
        none.textContent = 'Issue 链接：UNKNOWN（没有结构化证据）';
        card.appendChild(none);
      }
      queueList.appendChild(card);
    }
  }

  async function loadStatus() {
    refresh.disabled = true;
    try {
      const value = await window.cuPolicy.status();
      const proxy = value.proxy || {};
      const config = proxy.configuration || {};
      const listener = proxy.local_listener || {};
      const mihomo = proxy.mihomo || {};
      const devListener = mihomo.development_listener || {};
      proxyStatus.textContent = '配置：' + (config.state === 'CONFIGURED'
        ? config.source + '，端口 ' + config.port + (config.endpoint ? ' (' + config.endpoint + ')' : '')
        : 'UNKNOWN (' + (config.reason || '未公开') + ')') +
        '；本机监听：' + (listener.state || 'UNKNOWN') +
        '；进程身份：' + (listener.process_identity || 'UNKNOWN') +
        '；外网连通：' + (proxy.external_connectivity?.state || 'UNKNOWN') +
        ' (' + (proxy.external_connectivity?.reason || '无新鲜代理专项观测') + ')' +
        '；Mihomo：' + (mihomo.state || 'UNKNOWN') + ' / ' + (mihomo.version || 'UNKNOWN') +
        '，开发组：' + (mihomo.development_group_state || 'UNKNOWN') +
        '，127.0.0.1:' + (devListener.port || 17897) + '：配置 ' + (devListener.config_state || 'UNKNOWN') +
        ' / 监听 ' + (devListener.state || 'UNKNOWN') +
        '，出口：' + (mihomo.external_connectivity?.state || 'UNKNOWN') +
        ' (' + time(mihomo.external_connectivity?.observed_at) + ')' +
        '；来源/观测：' + (mihomo.source || config.source || 'UNKNOWN') + ' / ' + time(mihomo.observed_at || listener.observed_at || value.observed_at);

      const dispatcher = value.dispatcher || {};
      dispatcherStatus.textContent = (dispatcher.state === 'ENTRY_AVAILABLE'
        ? '按需入口可用（不是常驻服务）' : '入口状态 UNKNOWN') +
        '；最近本地记录文件变动：' + time(dispatcher.latest_local_record_mtime) +
        '；收件处理：' + (dispatcher.recipient_processing || 'UNKNOWN') +
        '；来源/观测：' + (dispatcher.source || 'UNKNOWN') + ' / ' + time(dispatcher.observed_at);

      const runner = value.runner || {};
      const dispatch = runner.latest_dispatch || {};
      const health = runner.watchdog_health || {};
      runnerStatus.textContent = '正式入口：' + (runner.entry_state || 'UNKNOWN') +
        '；最近派发记录：' + (dispatch.status || 'UNKNOWN') + ' / ' + time(dispatch.updated_at) +
        '；当前执行：' + (runner.current_execution || 'UNKNOWN') +
        '；Watchdog：' + (health.state || 'UNKNOWN') + ' / ' + time(health.observed_at) +
        (health.reason ? ' (' + health.reason + ')' : '') +
        '；入口来源/观测：' + (runner.entry_source || 'UNKNOWN') + ' / ' + time(runner.entry_observed_at);

      serviceList.replaceChildren();
      const services = Array.isArray(runner.runtime_services) ? runner.runtime_services : [];
      if (!services.length) {
        const missing = document.createElement('li'); missing.textContent = 'UNKNOWN (没有服务启动证明)';
        serviceList.appendChild(missing);
      }
      for (const service of services) {
        const item = document.createElement('li');
        item.textContent = (service.service_id || 'UNKNOWN') + '：' +
          (service.loaded_source || 'UNKNOWN') + '；进程 ' + (service.process_state || 'UNKNOWN') +
          '；启动证明 ' + time(service.observed_at) +
          (service.source_hash_prefix ? '；源码摘要 ' + service.source_hash_prefix : '') +
          (service.reason ? '；' + service.reason : '');
        serviceList.appendChild(item);
      }

      const consumed = value.policy_consumption || {};
      consumptionStatus.textContent = consumed.state === 'EXACT_READBACK_CONFIRMED'
        ? '最近策略消费：精确正文读回 v' + consumed.policy_revision + ' (' +
          (consumed.mode || consumed.effective_mode) + ')，接收角色 ' + consumed.recipient_role + '，' +
          time(consumed.confirmed_at) + '；来源：' + consumed.source
        : '最近策略消费：UNKNOWN (' + (consumed.reason || '尚无精确正文读回记录') + ')';
      observedAt.textContent = '观测时间：' + time(value.observed_at) +
        '；所有在线状态只代表列出的证据，不会启停后台。';
      renderQueue(value.queue);
      renderEvents(value.recent_events);
      renderRuns(value.run_summaries);
    } catch {
      proxyStatus.textContent = dispatcherStatus.textContent = runnerStatus.textContent = 'UNKNOWN (读取失败)';
      consumptionStatus.textContent = '最近策略消费：UNKNOWN (读取失败)';
      observedAt.textContent = '观测时间：UNKNOWN';
      serviceList.replaceChildren();
      const unknown = document.createElement('li'); unknown.textContent = 'UNKNOWN (读取失败)';
      serviceList.appendChild(unknown);
      renderQueue({ state: 'UNKNOWN', reason: '读取失败', items: [] });
      renderEvents({ state: 'UNKNOWN', reason: '读取失败', items: [] });
      renderRuns(null);
    } finally { refresh.disabled = false; }
  }

  refresh.addEventListener('click', loadStatus);
  for (const input of Object.values(filters)) if (input) input.addEventListener('input', () => {
    if (input !== filters.task && input !== filters.run) selectedRunId = '';
    if (input === filters.run) selectedRunId = filters.run.value.trim();
    renderEvents({
      state: recentEvents.length ? 'OBSERVED' : 'UNKNOWN', count: recentEvents.length,
      observed_at: null, items: recentEvents
    });
  });

  slider.addEventListener('change', async () => {
    if (!preference || busy || (preference.status !== 'UNSET' && preference.status !== 'READY')) return;
    const selected = preference.options[Number(slider.value)];
    if (!selected) return;
    busy = true;
    slider.disabled = true;
    show('正在原子保存本机策略…');
    try {
      const result = await window.cuPolicy.set({
        mode: selected.value,
        expectedRevision: preference.revision
      });
      if (result.status === 'SAVED') {
        render(result.preference);
      } else if (result.status === 'REVISION_CONFLICT') {
        render(result.preference);
        show('策略已被另一写入更新；已读回最新版本，请重新选择。', 'warning');
      } else {
        render(await window.cuPolicy.read());
        if (result.status !== 'INVALID_RECORD') {
          show('保存失败（' + result.status + '）；旧策略仍为准。', 'warning');
        }
      }
    } catch {
      await load();
      show('保存结果未确认；已重新读取本机版本，没有重试。', 'warning');
    } finally {
      busy = false;
      if (preference && (preference.status === 'UNSET' || preference.status === 'READY')) slider.disabled = false;
    }
  });

  load();
  loadStatus();
})();
