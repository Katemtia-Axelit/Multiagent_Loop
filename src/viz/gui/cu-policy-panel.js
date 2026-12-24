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
  const filters = {
    task: document.getElementById('filter-task'),
    phase: document.getElementById('filter-phase'),
    status: document.getElementById('filter-status'),
    source: document.getElementById('filter-source'),
    timeFrom: document.getElementById('filter-time-from'),
    timeTo: document.getElementById('filter-time-to')
  };
  let recentEvents = [];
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

  function renderEvents(snapshot) {
    const items = Array.isArray(snapshot?.items) ? snapshot.items : [];
    recentEvents = items;
    const task = filters.task.value.trim();
    const phase = filters.phase.value.trim();
    const state = filters.status.value.trim();
    const source = filters.source.value.trim();
    const timeFrom = filters.timeFrom.value ? Date.parse(filters.timeFrom.value) : null;
    const timeTo = filters.timeTo.value ? Date.parse(filters.timeTo.value) : null;
    const shown = items.filter((item) =>
      matchesFilter(item.task_id + ' ' + item.task_token, task) &&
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
        item.reference ? '记录 ' + item.reference : null].filter(Boolean);
      metadata.textContent = parts.join(' · ');
      entry.append(primary, metadata);
      eventList.appendChild(entry);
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
      renderEvents(value.recent_events);
    } catch {
      proxyStatus.textContent = dispatcherStatus.textContent = runnerStatus.textContent = 'UNKNOWN (读取失败)';
      consumptionStatus.textContent = '最近策略消费：UNKNOWN (读取失败)';
      observedAt.textContent = '观测时间：UNKNOWN';
      serviceList.replaceChildren();
      const unknown = document.createElement('li'); unknown.textContent = 'UNKNOWN (读取失败)';
      serviceList.appendChild(unknown);
      renderEvents({ state: 'UNKNOWN', reason: '读取失败', items: [] });
    } finally { refresh.disabled = false; }
  }

  refresh.addEventListener('click', loadStatus);
  for (const input of Object.values(filters)) input.addEventListener('input', () => renderEvents({
    state: recentEvents.length ? 'OBSERVED' : 'UNKNOWN', count: recentEvents.length,
    observed_at: null, items: recentEvents
  }));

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
