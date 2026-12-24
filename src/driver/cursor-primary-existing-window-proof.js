const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { findPuppeteer } = require('../transport/focus-free-transport');
const { DATA_ROOT: ROOT } = require('../core/paths');
const norm = x => typeof x === 'string' ? path.resolve(x).toLowerCase() : '';
const read = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').toUpperCase();

// Read-only fallback for an existing single-slot window. The selected chat must
// independently match a settled dispatch and its unchanged reviewed Plan.
async function prove(workspace, title, port) {
  const browser = await findPuppeteer().connect({
    browserURL: 'http://127.0.0.1:' + port, protocolTimeout: 10000
  });
  try {
    const pages = [];
    for (const page of await browser.pages()) {
      if (await page.title() === title) pages.push(page);
    }
    if (pages.length !== 1) throw Error('PAGE_NOT_UNIQUE');
    const selected = await pages[0].evaluate(() => {
      const tabs = [...document.querySelectorAll('[role="tab"][data-resource-name]')]
        .filter(e => e.getAttribute('aria-selected') === 'true' &&
          /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(e.getAttribute('data-resource-name') || ''));
      return tabs.map(e => e.getAttribute('data-resource-name'));
    });
    if (selected.length !== 1) throw Error('SELECTED_CHAT_NOT_UNIQUE');
    const matches = [];
    for (const file of fs.readdirSync(path.join(ROOT, 'collections'))) {
      if (!/^[A-Z0-9_]+\.json$/.test(file)) continue;
      const c = read(path.join(ROOT, 'collections', file));
      if (!c || norm(c.identity?.workspace) !== norm(workspace) ||
          c.identity?.conversation_id !== selected[0] || !c.plan_artifact?.path ||
          !title.includes(path.basename(c.plan_artifact.path))) continue;
      const token = c.task_token;
      if (!/^[A-Z0-9_]{12,110}$/.test(token || '')) continue;
      const d = read(path.join(ROOT, 'dispatches', token + '.json'));
      const s = read(path.join(ROOT, 'state', 'cursor-wake-failure-settlements', token + '.BuildComplete.json'));
      if (!d || d.conversation_id !== selected[0] || norm(d.workspace) !== norm(workspace) ||
          !s?.no_retry || s.status !== 'REVIEWED_TERMINAL_BUILD_MODEL_DEVIATION_NO_REPLAY' ||
          s.review?.source !== 'CONTROLLER_VERIFIED_CODEX_REVIEW' ||
          s.evidence?.task_token !== token || s.evidence?.conversation_id !== selected[0] ||
          norm(s.evidence?.workspace) !== norm(workspace) ||
          s.evidence?.plan_sha256 !== c.plan_artifact.sha256 ||
          !fs.existsSync(c.plan_artifact.path) || sha(c.plan_artifact.path) !== c.plan_artifact.sha256) continue;
      matches.push({ token, conversation_id: selected[0], plan_sha256: c.plan_artifact.sha256 });
    }
    if (matches.length !== 1) throw Error('SETTLED_BINDING_NOT_UNIQUE');
    return { ok: true, code: 'EXISTING_SETTLED_WINDOW_BOUND', ...matches[0] };
  } finally { browser.disconnect(); }
}
if (require.main === module) prove(process.argv[2], process.argv[3], Number(process.argv[4]))
  .then(x => console.log(JSON.stringify(x)), e => {
    console.log(JSON.stringify({ ok: false, code: e.message })); process.exitCode = 1;
  });
module.exports = { prove };
