'use strict';

(function () {
  const slider = document.getElementById('policy');
  const status = document.getElementById('status');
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
      show('已保存本机版本 v' + value.revision + '（' + label + '）；Agent 实际接收尚未确认。');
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
})();
