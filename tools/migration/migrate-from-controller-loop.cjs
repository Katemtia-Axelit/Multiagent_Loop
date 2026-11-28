#!/usr/bin/env node
/**
 * migrate-from-controller-loop.mjs
 * ---------------------------------------------------------------------------
 * Copies the reusable assets of `C:\Users\wn\.cursor\controller-loop` into this
 * repository under a normalized, high-cohesion layout, and rewrites every
 * path reference that would otherwise point at the old absolute location.
 *
 * Design rules (see ../AGENTS.md §工程哲学):
 *  1. HIGH COHESION   - a module lives with the modules it belongs to.
 *  2. LOW COUPLING    - cross-layer imports go through `src/core/paths.js`,
 *                       never through a hardcoded absolute path.
 *  3. MAINTAINABLE    - the mapping is declarative and re-runnable.
 *  4. EXTENSIBLE      - new layers plug in via the `LAYERS` map + package
 *                       `exports`, without touching existing modules.
 *
 * SAFETY: this script only READS the source tree. It never mutates, moves or
 * deletes anything under `C:\Users\wn\.cursor\controller-loop`.
 *
 * Usage:
 *   node tools/migration/migrate-from-controller-loop.mjs [--dry-run] [--verify]
 * ---------------------------------------------------------------------------
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const SRC = 'C:\\Users\\wn\\.cursor\\controller-loop';
const DST = path.resolve(__dirname, '..', '..');

const DRY_RUN = process.argv.includes('--dry-run');
const VERIFY = process.argv.includes('--verify');

/**
 * Live modules of the formal chain, grouped by layer.
 * Key   = filename in the source root
 * Value = destination directory relative to DST
 *
 * The layering mirrors the (acyclic) `require` graph observed in the source:
 *   core -> transport -> driver -> {dispatch, batch, collect, relay, watchers}
 */
const LAYERS = {
  core: [
    'batch-token-ownership.js',
    'task-contract-v2.js',
    'plan-artifact-proof.js',
    'cursor-shared-lock.js',
    'cursor-shared-lock-holder.ps1',
    'cursor-model-profile.js',
    'controller-lifecycle-failure-policy.js',
  ],
  transport: [
    'focus-free-transport.js',
    'focus-free-bridge.js',
    'cursor-cdp-readonly.js',
  ],
  driver: [
    'cursor-focus-free-core.js',
    'cursor-cdp-isolated-driver.js',
    'cursor-cdp-os-guard.ps1',
    'cursor-primary-cdp-driver.js',
    'cursor-primary-cdp-cutover.ps1',
    'cursor-primary-task-runner.js',
  ],
  dispatch: [
    'controller-dispatch-task.js',
    'controller-dispatch-worker.js',
    'scheduler.js',
    'dispatch.ps1',
    'cursor-cdp-formal-dispatch.js',
  ],
  batch: [
    'batch-supervisor.js',
    'batch-gate.js',
  ],
  collect: [
    'controller-loop.js',
    'controller-inbox.js',
    'controller-lifecycle-inspect.js',
  ],
  relay: [
    'visible-tab-relay.js',
    'visible-tab-status.js',
  ],
  watchers: [
    'long-running-watch.js',
    'late-handoff-reconciler.js',
    'controller-activity-watchdog.js',
  ],
  bridge: [
    'chatgpt-bridge.ps1',
    'open-dedicated-chatgpt-login.ps1',
  ],
  'dev-env': [
    'controller-dev-environment.ps1',
    'controller-dev-dc-headless.js',
    'controller-dev-clash-trust.ps1',
    'controller-runtime-headless.vbs',
    'controller-runtime-ensure.ps1',
    'controller-runtime-headless-install.ps1',
    'controller-runtime-schedule.ps1',
  ],
};

/**
 * RELOCATABLE modules.
 *
 * These are COPIED into the runtime data root before being executed, and they
 * read/write state next to themselves. Their "root" is therefore wherever the
 * running copy lives, NOT a global constant. In the flat source layout this
 * was expressed as `const ROOT = __dirname`; the migration must preserve that
 * meaning, otherwise the module would look for state in the wrong place.
 *
 * Resolution order in src/core/paths.js:
 *   CONTROLLER_LOOP_ROOT  ->  the module's own directory
 */
const RELOCATABLE = new Set([
  'controller-dispatch-worker.js',
]);

/** Operator-facing service wrappers and entry points. */
const SCRIPTS = [
  'start-visible-tab-relay.ps1',
  'stop-visible-tab-relay.ps1',
  'rollback-visible-tab-relay.ps1',
  'activate-visible-tab-relay.ps1',
  'start-focus-free-bridge.ps1',
  'stop-focus-free-bridge.ps1',
  'activate-focus-free-bridge.ps1',
  'start-controller-activity-watchdog.ps1',
  'stop-controller-activity-watchdog.ps1',
  'start-late-handoff-watch.ps1',
  'start-long-running-watch.ps1',
  'start-chatgpt-bridge.ps1',
  'stop-chatgpt-bridge.ps1',
  'START_CURSOR_DISPATCH.cmd',
];

/** Chrome extension (Edge visible-tab relay). */
const EXTENSION_DIR = 'edge-visible-extension';

/** Sanitized publishable snapshot from the source tree. */
const PUBLISH_DIR = 'publish/cursor-chatgpt-controller-v1';

/** Documentation mapping: source path (relative to SRC) -> destination (relative to DST). */
const DOC_MAP = {
  // --- governance / canonical role contracts -------------------------------
  'CONTROLLER_KERNEL.md': 'docs/governance/CONTROLLER_KERNEL.md',
  'START_HERE_CONTROLLER.md': 'docs/governance/START_HERE_CONTROLLER.md',
  'START_HERE_MAIN_CONTROLLER.md': 'docs/governance/START_HERE_MAIN_CONTROLLER.md',
  'knowledge/CONTROLLER_GOVERNANCE_KERNEL.md': 'docs/governance/knowledge/CONTROLLER_GOVERNANCE_KERNEL.md',
  'knowledge/CONTINUITY_STATE.md': 'docs/governance/knowledge/CONTINUITY_STATE.md',
  'knowledge/READING_PATHS.md': 'docs/governance/knowledge/READING_PATHS.md',
  'knowledge/HISTORY_INDEX.md': 'docs/governance/knowledge/HISTORY_INDEX.md',
  'knowledge/DOC_INDEX.json': 'docs/governance/knowledge/DOC_INDEX.json',
  'handoff/MAIN_CONTROLLER_BACKLOG.md': 'docs/governance/MAIN_CONTROLLER_BACKLOG.md',

  // --- architecture / verified baselines -----------------------------------
  'docs/AGENT_MODULAR_DEVELOPMENT_CONFIRMED_BASELINE_20261120.md': 'docs/architecture/AGENT_MODULAR_DEVELOPMENT_CONFIRMED_BASELINE_20261120.md',
  'docs/DISPATCH_RECEIPT_RELIABILITY_V1_20261115.md': 'docs/architecture/DISPATCH_RECEIPT_RELIABILITY_V1_20261115.md',
  'CONTROLLER_LIFECYCLE_INTERFACE_20261012.md': 'docs/architecture/CONTROLLER_LIFECYCLE_INTERFACE_20261012.md',
  'FORMAL_PRIMARY_DISPATCH_RUNNER_DESIGN_20261012.md': 'docs/architecture/FORMAL_PRIMARY_DISPATCH_RUNNER_DESIGN_20261012.md',
  'CONTROLLER_CHAIN_INTEGRITY_AUDIT_20261012.md': 'docs/architecture/CONTROLLER_CHAIN_INTEGRITY_AUDIT_20261012.md',
  'ART_ASSET_SECURITY_AUDIT_20261012.md': 'docs/architecture/ART_ASSET_SECURITY_AUDIT_20261012.md',
  'CONTROLLER_SUCCESSOR_MANUAL.md': 'docs/architecture/CONTROLLER_SUCCESSOR_MANUAL.md',

  // --- operations / runbooks ------------------------------------------------
  'DEV_ENVIRONMENT_ONECLICK_20261009.md': 'docs/operations/DEV_ENVIRONMENT_ONECLICK_20261009.md',
  'CONTROLLER_ACTIVITY_WATCHDOG_RUNBOOK_20261023.md': 'docs/operations/CONTROLLER_ACTIVITY_WATCHDOG_RUNBOOK_20261023.md',
  'CURSOR_FOCUS_FREE_RUNBOOK_20261009.md': 'docs/operations/CURSOR_FOCUS_FREE_RUNBOOK_20261009.md',
  'VISIBLE_TAB_FOCUS_FREE_RUNBOOK_20261008.md': 'docs/operations/VISIBLE_TAB_FOCUS_FREE_RUNBOOK_20261008.md',
  'FOCUS_FREE_INFRA_RUNBOOK_20261008.md': 'docs/operations/FOCUS_FREE_INFRA_RUNBOOK_20261008.md',
  'docs/UIA_TAB_AGENT_CONTROL_20261123.md': 'docs/operations/UIA_TAB_AGENT_CONTROL_20261123.md',
  'BATCH_TURN_POLICY.md': 'docs/operations/BATCH_TURN_POLICY.md',
  'TASK_CONTRACT_V2_RELEASE_POLICY.md': 'docs/operations/TASK_CONTRACT_V2_RELEASE_POLICY.md',

  // --- decisions / proposals -------------------------------------------------
  'docs/架构升级构想_资料吸收与落地计划_20261124.md': 'docs/decisions/架构升级构想_资料吸收与落地计划_20261124.md',
  'docs/基础设施升级构想.md': 'docs/decisions/基础设施升级构想.md',

  // --- history ---------------------------------------------------------------
  'docs/ROUNDTABLE_MULTIVENDOR_HISTORY_20261126.md': 'docs/history/ROUNDTABLE_MULTIVENDOR_HISTORY_20261126.md',
  'HANDOFF_CHANGELOG_20261008.md': 'docs/history/HANDOFF_CHANGELOG_20261008.md',
  'HANDOFF_CHANGELOG_20261010.md': 'docs/history/HANDOFF_CHANGELOG_20261010.md',
  'SUCCESSOR_DELTA_20261008.md': 'docs/history/SUCCESSOR_DELTA_20261008.md',
  'SUCCESSOR_DELTA_20261010.md': 'docs/history/SUCCESSOR_DELTA_20261010.md',
  'TAKEOVER_HANDOFF.md': 'docs/history/TAKEOVER_HANDOFF.md',
  'NEXT_CONTROLLER_INIT_20261010.md': 'docs/history/NEXT_CONTROLLER_INIT_20261010.md',
  'BAT_AND_M4_REAL_WRITE_20261010.md': 'docs/history/BAT_AND_M4_REAL_WRITE_20261010.md',
  'INCIDENT_M1_3A_MISSED_NOTIFICATION_20261011.md': 'docs/history/INCIDENT_M1_3A_MISSED_NOTIFICATION_20261011.md',
  'M4_EVENT_AND_HOOK_DIAG_20261010.md': 'docs/history/M4_EVENT_AND_HOOK_DIAG_20261010.md',
  'M4_WAKE_AND_SYNTHETIC_FOLLOWUP_20261010.md': 'docs/history/M4_WAKE_AND_SYNTHETIC_FOLLOWUP_20261010.md',
  'M4_WRITE_ENVELOPE_SAFE_REVIEW_20261009.md': 'docs/history/M4_WRITE_ENVELOPE_SAFE_REVIEW_20261009.md',
  'POST_REBOOT_RECOVERY_M4_PROGRESS_20261009.md': 'docs/history/POST_REBOOT_RECOVERY_M4_PROGRESS_20261009.md',
  'PRIMARY_CURSOR_REAL_GUI_CDP_20261009.md': 'docs/history/PRIMARY_CURSOR_REAL_GUI_CDP_20261009.md',
  'REBOOT_AUDIT_20261010.md': 'docs/history/REBOOT_AUDIT_20261010.md',
  'incident-evidence/INCIDENT_20261030_LATE_HANDOFF_DELIVERY_REPAIR.md': 'docs/history/INCIDENT_20261030_LATE_HANDOFF_DELIVERY_REPAIR.md',
  'docs/gemini-collaboration-archive/README_归档说明.md': 'docs/history/gemini-collaboration-archive/README_归档说明.md',
  'docs/gemini-collaboration-archive/SHA256SUMS.txt': 'docs/history/gemini-collaboration-archive/SHA256SUMS.txt',
  'docs/gemini-collaboration-archive/SOURCE_MANIFEST.md': 'docs/history/gemini-collaboration-archive/SOURCE_MANIFEST.md',
  'docs/gemini-collaboration-archive/05_确认成果与未决事项.md': 'docs/history/gemini-collaboration-archive/05_确认成果与未决事项.md',

  // --- transcripts (raw user material) ---------------------------------------
  'docs/本地Agent的真正瓶颈与优化方向_全文转录.md': 'docs/transcripts/本地Agent的真正瓶颈与优化方向_全文转录.md',
  'docs/ChatGPT与Codex额度将合并_全文转录.md': 'docs/transcripts/ChatGPT与Codex额度将合并_全文转录.md',
};

/** governance-control/*.md -> docs/governance/governance-control/ */
const GOVERNANCE_CONTROL_PREFIX = 'governance-control/';

/** gemini-collaboration-archive remaining files -> docs/history/gemini-collaboration-archive/ */
const GEMINI_PREFIX = 'docs/gemini-collaboration-archive/';

/** Execution-record directories that are NOT copied; indexed instead. */
const RECORD_DIRS = [
  'collections', 'tasks', 'state', 'dispatches', 'envelopes', 'reviews', 'events',
  'batch-ledgers', 'batches', 'batch-inputs', 'dispatch-plans', 'dispatch-prompts',
  'handoff', 'logs', 'recovery-backups', 'publish',
  'cursor-cdp-isolated-profile', 'cursor-cdp-isolated-profile-B', 'cursor-cdp-isolated-profile-C',
  'dedicated-chatgpt-profile', 'isolated-browser-probe-profile',
  'scratch-cursor-focusfree', 'scratch-cursor-focusfree-2',
];

/** Machine-local / non-source artefacts excluded from the repository. */
const EXCLUDE_FILES = new Set([
  'visible-tab-secret.json',      // credential
  'TAKEOVER_STATE.json',          // session state, contains prior-session tokens
  'TAKEOVER_STATE.before_successor_20261010.json',
]);

const EXCLUDE_EXT = new Set(['.pid', '.lock', '.tmp', '.bak']);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const report = [];
const copied = [];
const skipped = [];
const rewrites = [];

function rel(p) { return path.relative(DST, p).split(path.sep).join('/'); }

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function ensureDir(dir) {
  if (!DRY_RUN) fs.mkdirSync(dir, { recursive: true });
}

function writeFile(target, content) {
  ensureDir(path.dirname(target));
  if (!DRY_RUN) fs.writeFileSync(target, content);
}

function copyBinary(srcFile, dstFile) {
  ensureDir(path.dirname(dstFile));
  if (!DRY_RUN) fs.copyFileSync(srcFile, dstFile);
  copied.push({ from: path.relative(SRC, srcFile).split(path.sep).join('/'), to: rel(dstFile) });
}

function toPosix(p) { return p.split(path.sep).join('/'); }

/** Relative import specifier from one file to another (both absolute). */
function importSpecifier(fromFile, toFile) {
  let spec = toPosix(path.relative(path.dirname(fromFile), toFile));
  if (!spec.startsWith('.')) spec = './' + spec;
  return spec;
}

// ---------------------------------------------------------------------------
// 1. Build the destination map for code files
// ---------------------------------------------------------------------------

/** @type {Map<string,string>} source relative path -> destination relative path */
const fileMap = new Map();

for (const [layer, files] of Object.entries(LAYERS)) {
  for (const f of files) fileMap.set(f, `src/${layer}/${f}`);
}
for (const f of SCRIPTS) fileMap.set(f, `scripts/${f}`);

// Extension assets
const extSrc = path.join(SRC, EXTENSION_DIR);
if (fs.existsSync(extSrc)) {
  for (const f of fs.readdirSync(extSrc)) {
    fileMap.set(`${EXTENSION_DIR}/${f}`, `extension/edge-visible/${f}`);
  }
}

// Publishable sanitized snapshot
const pubSrc = path.join(SRC, PUBLISH_DIR);
if (fs.existsSync(pubSrc)) {
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(abs, r);
      else fileMap.set(`${PUBLISH_DIR}/${r}`, `archive/publish-snapshots/${r}`);
    }
  };
  walk(pubSrc, '');
}

// Tests
// The source `tests/` directory mixes REAL test files with fixtures.
// A `*.test.js` there is a test and belongs in tests/<kind>/;
// everything else is a fixture and belongs in tests/fixtures-src/.
const testsSrc = path.join(SRC, 'tests');
if (fs.existsSync(testsSrc)) {
  const walk = (dir, subPath) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      const r = subPath ? `${subPath}/${e.name}` : e.name;
      if (e.isDirectory()) { walk(abs, r); continue; }
      if (/\.test\.js$/.test(e.name)) {
        const kind = /(integration|e2e|mv3)/i.test(e.name) ? 'integration' : 'unit';
        fileMap.set(`tests/${r}`, `tests/${kind}/${e.name}`);
      } else {
        fileMap.set(`tests/${r}`, `tests/fixtures-src/${r}`);
      }
    }
  };
  walk(testsSrc, '');
}

// ---------------------------------------------------------------------------
// 2. Classify remaining root-level code files
// ---------------------------------------------------------------------------

const rootFiles = fs.readdirSync(SRC, { withFileTypes: true })
  .filter((e) => e.isFile())
  .map((e) => e.name);

const CODE_EXT = new Set(['.js', '.cjs', '.ps1', '.py', '.cmd', '.vbs']);

/**
 * All test sources, loaded up-front so that sibling fixtures can be matched
 * to the test that needs them.
 */
const TEST_SOURCES = [];
for (const name of rootFiles) {
  if (!/\.test\.js$/.test(name)) continue;
  const kind = /(integration|e2e|mv3)/i.test(name) ? 'integration' : 'unit';
  const abs = path.join(SRC, name);
  if (!fs.existsSync(abs)) continue;
  TEST_SOURCES.push({ file: { name, text: fs.readFileSync(abs, 'utf8') }, kind });
}

for (const name of rootFiles) {
  if (fileMap.has(name)) continue;
  const ext = path.extname(name).toLowerCase();
  if (!CODE_EXT.has(ext)) continue;
  if (EXCLUDE_FILES.has(name)) { skipped.push({ file: name, reason: 'excluded by policy (credential/session state)' }); continue; }
  if (EXCLUDE_EXT.has(ext)) { skipped.push({ file: name, reason: 'excluded by policy (machine-local artefact)' }); continue; }

  if (/\.test\.js$/.test(name)) {
    const kind = /(integration|e2e|mv3)/i.test(name) ? 'integration' : 'unit';
    fileMap.set(name, `tests/${kind}/${name}`);
    continue;
  }

  // Test fixtures that a test loads as its SIBLING (`path.join(__dirname, x)`)
  // must stay next to that test. Detect them by scanning the test sources for
  // a sibling reference, and place them in the same tests/<kind> directory.
  const fixtureOwner = findTestFixtureOwner(name);
  if (fixtureOwner) {
    fileMap.set(name, `tests/${fixtureOwner}/${name}`);
    continue;
  }

  // Project-scoped dispatch scripts (AR03 / learning-tool) -> tools/project-scripts
  if (/^dispatch-(controller-dev-env|gacha|m1-|m0)/i.test(name) || /^m4-/i.test(name) || /^record-/i.test(name) || /^reconcile-/i.test(name)) {
    fileMap.set(name, `tools/project-scripts/${name}`);
    continue;
  }
  // Everything else is a one-off probe / audit / smoke script.
  fileMap.set(name, `tools/probes/${name}`);
}

/**
 * Find the test that treats `fileName` as a sibling fixture.
 *
 * A test that loads a file as a sibling (`path.join(root, '<file>')` where
 * `root` is `__dirname`) expects `<file>` to sit in the same directory. After
 * the restructure the test moves to tests/<kind>/, so the fixture must move
 * with it.
 */
function findTestFixtureOwner(fileName) {
  if (!TEST_SOURCES.length) return null;
  const escaped = fileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // The file name must appear as a path segment inside a path.join(...) call.
  const inPathJoin = new RegExp(`path\\.join\\([^)]*['"\`]${escaped}['"\`]`, 's');
  for (const { file, kind } of TEST_SOURCES) {
    if (!inPathJoin.test(file.text)) continue;
    // Only a test whose "root" is its own directory treats siblings as local.
    const usesOwnDir = /__dirname/.test(file.text);
    if (usesOwnDir) return kind;
  }
  return null;
}

// ---------------------------------------------------------------------------
// 3. Path rewriting
// ---------------------------------------------------------------------------

/** The single source of truth for every filesystem location in this repo. */
const PATHS_MODULE = `'use strict';

const os = require('node:os');
const path = require('node:path');

/**
 * CODE_ROOT - the root of this repository (code + contracts + tests).
 *             Resolved from this file's location, never hardcoded.
 */
const CODE_ROOT = path.resolve(__dirname, '..', '..');

/**
 * DATA_ROOT - the mutable runtime record tree (tasks / state / dispatches /
 *             collections / reviews / envelopes / events / batch-ledgers).
 *             This is EXTERNAL to the repository: runtime evidence is not
 *             version-controlled. Override with CONTROLLER_LOOP_ROOT.
 */
const DATA_ROOT =
  process.env.CONTROLLER_LOOP_ROOT ||
  path.join(os.homedir(), '.cursor', 'controller-loop');

/**
 * RELOCATABLE_ROOT - the directory the calling module itself lives in.
 *
 * Some modules are COPIED into the data root at runtime (the dispatch worker
 * is spawned from the data root so that it can read and write state next to
 * itself). For those, the "root" is wherever the copy lives, not a global.
 * Resolution order:
 *   1. CONTROLLER_LOOP_ROOT  (explicit relocation)
 *   2. the module's own directory
 *
 * Fixed modules must use DATA_ROOT instead.
 */
const RELOCATABLE_ROOT =
  process.env.CONTROLLER_LOOP_ROOT || __dirname;

/** Cursor agent trace root. Override with CONTROLLER_LOOP_TRACE_ROOT. */
const TRACE_ROOT =
  process.env.CONTROLLER_LOOP_TRACE_ROOT ||
  path.join(os.homedir(), '.cursor', 'agent-traces');

/** Cursor project root. Override with CONTROLLER_LOOP_PROJECTS_ROOT. */
const PROJECTS_ROOT =
  process.env.CONTROLLER_LOOP_PROJECTS_ROOT ||
  path.join(os.homedir(), '.cursor', 'projects');

/** Resolve a path inside the runtime data root. */
const data = (...parts) => path.join(DATA_ROOT, ...parts);

/** Resolve a path inside this repository. */
const code = (...parts) => path.join(CODE_ROOT, ...parts);

module.exports = {
  CODE_ROOT,
  DATA_ROOT,
  RELOCATABLE_ROOT,
  TRACE_ROOT,
  PROJECTS_ROOT,
  data,
  code,
};
`;

/**
 * Rewrite the absolute source-root reference in a JS module.
 * Every variant observed in the source tree is normalised to `paths.js`.
 */
function rewriteJs(text, destAbs, map) {
  const relCore = importSpecifier(destAbs, path.join(DST, 'src', 'core', 'paths.js'));
  const need = relCore.startsWith('.') ? relCore : './' + relCore;
  // A relocatable module keeps "the directory I live in" as its root.
  const rootConst = RELOCATABLE.has(path.basename(destAbs)) ? 'RELOCATABLE_ROOT' : 'DATA_ROOT';
  let out = text;
  const before = out;

  // 1. `const ROOT=process.env.CONTROLLER_LOOP_ROOT||path.join(os.homedir(),'.cursor','controller-loop');`
  // 2. `const ROOT = process.env.CONTROLLER_LOOP_ROOT || path.join(HOME, '.cursor', 'controller-loop');`
  // 3. `const ROOT=process.env.CONTROLLER_LOOP_ROOT||__dirname;`
  out = out.replace(
    /const\s+(ROOT|root)\s*=\s*process\.env\.CONTROLLER_LOOP_ROOT\s*\|\|\s*(?:path\.join\((?:os\.homedir\(\)|HOME)\s*,\s*'\.cursor'\s*,\s*'controller-loop'\)|__dirname)\s*;/g,
    (_m, name) => `const { DATA_ROOT: ${name} } = require('${need}');`
  );

  // 4. `const ROOT=path.join(os.homedir(),'.cursor','controller-loop');` (no env override)
  out = out.replace(
    /const\s+(ROOT|root)\s*=\s*path\.join\((?:os\.homedir\(\)|HOME)\s*,\s*'\.cursor'\s*,\s*'controller-loop'\)\s*;/g,
    (_m, name) => `const { DATA_ROOT: ${name} } = require('${need}');`
  );

  // 5. `const ROOT=path.join(os.homedir(), '.cursor', 'controller-loop');` (spaced variant)
  out = out.replace(
    /const\s+(ROOT|root)\s*=\s*path\.join\((?:os\.homedir\(\)|HOME)\s*,\s*'\.cursor'\s*,\s*'controller-loop'\)\s*;/g,
    (_m, name) => `const { DATA_ROOT: ${name} } = require('${need}');`
  );

  // 6. `const root = path.join(os.homedir(),'.cursor','controller-loop');`
  out = out.replace(
    /const\s+(ROOT|root)\s*=\s*path\.join\(os\.homedir\(\)\s*,\s*'\.cursor'\s*,\s*'controller-loop'\)\s*;/g,
    (_m, name) => `const { DATA_ROOT: ${name} } = require('${need}');`
  );

  // 7. `const ROOT=__dirname;`
  //
  //    In the flat source layout there was only ONE directory, so `__dirname`
  //    meant "repo root" and served as BOTH code root and data root. After the
  //    restructure those two roles diverge, and `__dirname` means different
  //    things per module:
  //
  //      - RELOCATABLE modules (the dispatch worker) are COPIED into the data
  //        root on their own and read/write state next to themselves. They
  //        must therefore keep using their OWN directory, and must NOT depend
  //        on src/core/paths.js (that file is not copied with them).
  //      - FIXED modules live in the code tree, so their root is the global
  //        data root, resolved through src/core/paths.js.
  if (/\b(?:tasks|state|dispatches|collections|reviews|envelopes|events|batch-ledgers)\b/.test(out)) {
    if (rootConst === 'RELOCATABLE_ROOT') {
      // Self-contained: no external dependency, safe to copy anywhere.
      out = out.replace(/const\s+(ROOT|root)\s*=\s*__dirname\s*;/g,
        (_m, name) => `const ${name} = process.env.CONTROLLER_LOOP_ROOT || __dirname;`);
    } else {
      out = out.replace(/const\s+(ROOT|root)\s*=\s*__dirname\s*;/g,
        (_m, name) => `const { DATA_ROOT: ${name} } = require('${need}');`);
    }
  }

  // 8. Trace root / projects root -> paths.js
  out = out.replace(
    /const\s+(TRACE_ROOT|traceRoot)\s*=\s*process\.env\.CONTROLLER_LOOP_TRACE_ROOT\s*\|\|\s*path\.join\((?:os\.homedir\(\)|HOME|f\.home)\s*,\s*'\.cursor'\s*,\s*'agent-traces'(?:\s*,\s*[^)]*)?\)\s*;/g,
    (_m, name) => `const { TRACE_ROOT: ${name} } = require('${need}');`
  );
  out = out.replace(
    /const\s+(PROJECTS_ROOT)\s*=\s*process\.env\.CONTROLLER_LOOP_PROJECTS_ROOT\s*\|\|\s*path\.join\((?:os\.homedir\(\)|HOME)\s*,\s*'\.cursor'\s*,\s*'projects'\)\s*;/g,
    (_m, name) => `const { PROJECTS_ROOT: ${name} } = require('${need}');`
  );

  // 9. Spawning a sibling script by ROOT-relative name.
  //
  //    A FIXED module must reference the code tree, because that is where
  //    the script now lives. A RELOCATABLE module is copied into the data
  //    root ALONE, so it cannot import paths.js; it must resolve its
  //    siblings by looking in its own directory first and falling back to
  //    the known code tree.
  if (rootConst === 'RELOCATABLE_ROOT') {
    out = out.replace(/path\.join\(ROOT\s*,\s*'([^']+\.js)'\)/g,
      (_m, name) => `resolveSibling('${name}')`);
    out = out.replace(/cwd\s*:\s*ROOT\b/g, `cwd: ROOT`);
    // Inject the helper right after the ROOT declaration.
    out = out.replace(/(const\s+ROOT\s*=\s*process\.env\.CONTROLLER_LOOP_ROOT\s*\|\|\s*__dirname;)/,
      `$1
/**
 * Resolve a sibling script. This module is copied into the runtime data root
 * on its own, so its siblings may be either next to it or in the code tree.
 *
 * The code tree is located relative to this file when this module still
 * lives in the repository, and falls back to the runtime data root when it
 * has been copied out to run.
 */
function resolveSibling(name){
  const local=path.join(__dirname,name);
  if(fs.existsSync(local))return local;
  const rel=name.includes('controller-loop')?['collect']:['driver'];
  const candidate=path.join(__dirname,'..','..','src',...rel,name);
  if(fs.existsSync(candidate))return candidate;
  return local;
}`);
  } else {
    out = out.replace(/path\.join\(ROOT\s*,\s*'controller-loop\.js'\)/g,
      `path.join(require('${need}').CODE_ROOT, 'src', 'collect', 'controller-loop.js')`);
    out = out.replace(/path\.join\(ROOT\s*,\s*'dispatch\.ps1'\)/g,
      `path.join(require('${need}').CODE_ROOT, 'src', 'dispatch', 'dispatch.ps1')`);

    // 10. `cwd: ROOT` for spawned children -> CODE_ROOT (the child resolves its own data root).
    out = out.replace(/cwd\s*:\s*ROOT\b/g, `cwd: require('${need}').CODE_ROOT`);
  }

  // 11. `path.join(__dirname,'<file>')` where <file> is a migrated module.
  //     In the source tree every module sat in one flat root directory, so
  //     `__dirname` meant "the repo root". After the restructure the file may
  //     live in a different layer, so the reference must be redirected.
  //     NOTE: the replacement is anchored on __dirname, NOT path.resolve():
  //     path.resolve() is CWD-dependent and would break the test suite when
  //     it is invoked from any directory other than the repo root.
  out = out.replace(/path\.join\(__dirname\s*,\s*'([^']+\.js)'\)/g, (m, name) => {
    const dstRel = map.get(name);
    if (!dstRel) return m;
    const spec = importSpecifier(destAbs, path.join(DST, dstRel));
    rewrites.push({ file: rel(destAbs), kind: 'dirname-module', from: `__dirname/${name}`, to: spec });
    return `path.join(__dirname, '${spec}')`;
  });

  // 11b. `path.resolve('<relative>')` is CWD dependent -> anchor on __dirname.
  out = out.replace(/path\.resolve\(\s*'(\.\.?\/[^']+\.js)'\s*\)/g, (m, target) => {
    const resolved = path.posix.normalize(path.posix.join('__dir__', target));
    const dstRel = map.get(resolved);
    if (!dstRel) return m;
    const spec = importSpecifier(destAbs, path.join(DST, dstRel));
    rewrites.push({ file: rel(destAbs), kind: 'resolve-module', from: target, to: spec });
    return `path.join(__dirname, '${spec}')`;
  });

  // 12. `path.join(__dirname,'edge-visible-extension')` -> the extension dir.
  out = out.replace(/path\.join\(__dirname\s*,\s*'edge-visible-extension'\)/g, () => {
    rewrites.push({ file: rel(destAbs), kind: 'dirname-extension', from: '__dirname/edge-visible-extension', to: 'CODE_ROOT/extension/edge-visible' });
    return `path.join(require('${need}').CODE_ROOT, 'extension', 'edge-visible')`;
  });

  // 13. `path.join(__dirname,'<dir>','<file>')` for the extension sub-files.
  out = out.replace(/path\.join\(__dirname\s*,\s*'edge-visible-extension'\s*,\s*'([^']+)'\)/g, (_m, f) => {
    rewrites.push({ file: rel(destAbs), kind: 'dirname-extension', from: `__dirname/edge-visible-extension/${f}`, to: `CODE_ROOT/extension/edge-visible/${f}` });
    return `path.join(require('${need}').CODE_ROOT, 'extension', 'edge-visible', '${f}')`;
  });

  // 14. `path.join(__dirname,'<ps1>')` for a migrated PowerShell helper.
  out = out.replace(/path\.join\(__dirname\s*,\s*'([^']+\.ps1)'\)/g, (m, name) => {
    const dstRel = map.get(name);
    if (!dstRel) return m;
    const spec = importSpecifier(destAbs, path.join(DST, dstRel));
    rewrites.push({ file: rel(destAbs), kind: 'dirname-module', from: `__dirname/${name}`, to: spec });
    return `path.join(__dirname, '${spec}')`;
  });

  // 15. A test that uses its own directory as the runtime data root must
  //     PIN that root for the code under test, otherwise the controller
  //     would read and write the REAL data root while the test writes its
  //     fixtures next to itself. The two must agree.
  //
  //     Detected form: `const ROOT=__dirname` (or `root=__dirname`) in a test,
  //     combined with a spawn of a controller script.
  if (/\.test\.js$/.test(path.basename(destAbs)) &&
      /(?:const\s+(?:ROOT|root)\s*=\s*__dirname)/.test(out)) {
    if (!/CONTROLLER_LOOP_ROOT\s*[:=]/.test(out)) {
      out = out.replace(
        /((?:const\s+(?:ROOT|root)\s*=\s*__dirname[^;]*;))/,
        `$1
// Pin the runtime data root to this test's own directory so that the code
// under test reads the SAME fixtures this test writes, and so that the real
// runtime data root is never touched.
process.env.CONTROLLER_LOOP_ROOT=__dirname;`
      );
      rewrites.push({ file: rel(destAbs), kind: 'test-root-pin', from: 'ROOT=__dirname', to: 'CONTROLLER_LOOP_ROOT=__dirname' });
    }
  }

  if (out !== before) {
    rewrites.push({ file: rel(destAbs), kind: 'js-paths' });
  }
  return out;
}

/**
 * Rewrite the absolute source-root reference in a PowerShell module.
 *
 * The replacement form is intentionally Windows PowerShell 5.1 compatible
 * (`if/elseif/else` + `Join-Path`), NOT the PS7-only `??` operator: several
 * of these scripts are invoked via `powershell.exe`, and `??` would be a
 * parse error there. It also avoids emitting `(` `)` around a path that is
 * immediately concatenated with `\`, which is not valid PowerShell.
 */
function rewritePs1(text, destAbs) {
  // `$( ... )` subexpression form: valid in Windows PowerShell 5.1 AND PS7,
  // and usable as an argument (e.g. inside a param() default value).
  const DATA_ROOT_EXPR = "$(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\\controller-loop' })";

  let out = text;

  // `$root = Join-Path $HOME '.cursor\controller-loop'`
  out = out.replace(
    /\$root(\s*)=\s*Join-Path\s+\$HOME\s+'\.cursor\\controller-loop'/g,
    (_m, sp) => `$root${sp}= if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\\controller-loop' }`
  );

  // `$ControllerRoot = Join-Path $HOME '.cursor\controller-loop'`
  out = out.replace(
    /\$ControllerRoot(\s*)=\s*Join-Path\s+\$HOME\s+'\.cursor\\controller-loop'/g,
    (_m, sp) => `$ControllerRoot${sp}= if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\\controller-loop' }`
  );

  // `$Root = Join-Path $HOME '.cursor\controller-loop'` (chatgpt-bridge.ps1),
  // preserving the existing BRIDGE_ROOT_OVERRIDE precedence.
  out = out.replace(
    /\$Root(\s*)=\s*Join-Path\s+\$HOME\s+'\.cursor\\controller-loop'/g,
    (_m, sp) => `$Root${sp}= if ($env:BRIDGE_ROOT_OVERRIDE) { $env:BRIDGE_ROOT_OVERRIDE } elseif ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\\controller-loop' }`
  );

  // `Join-Path $HOME '.cursor\controller-loop\<rest>'` -> Join-Path <root> '<rest>'
  out = out.replace(
    /Join-Path\s+\$HOME\s+'\.cursor\\controller-loop\\([^']+)'/g,
    (_m, rest) => `Join-Path ${DATA_ROOT_EXPR} '${rest}'`
  );

  // `Join-Path $HOME '.cursor\controller-loop'` alone (already handled above,
  // but keep any remaining occurrence consistent).
  out = out.replace(
    /Join-Path\s+\$HOME\s+'\.cursor\\controller-loop'/g,
    DATA_ROOT_EXPR
  );

  // `[string]$Config = "$HOME\.cursor\controller-loop\bridge-config.json"`
  out = out.replace(
    /\[string\]\$Config\s*=\s*"\$HOME\\\.cursor\\controller-loop\\([^"]+)"/g,
    (_m, rest) => `[string]$Config = (Join-Path ${DATA_ROOT_EXPR} '${rest}')`
  );

  // `[string]$BridgeScript = "$HOME\.cursor\controller-loop\chatgpt-bridge.ps1"`
  // The bridge script now lives in THIS repo: src/bridge/chatgpt-bridge.ps1
  out = out.replace(
    /\[string\]\$BridgeScript\s*=\s*"\$HOME\\\.cursor\\controller-loop\\([^"]+)"/g,
    (_m, rest) => `[string]$BridgeScript = (Join-Path (Split-Path -Parent $PSScriptRoot) 'src\\bridge\\${rest}')`
  );

  if (out !== text) rewrites.push({ file: rel(destAbs), kind: 'ps1-paths' });
  return out;
}

/**
 * Rewrite absolute source-root references embedded in string literals
 * (e.g. `readFileSync('C:/Users/wn/.cursor/controller-loop/dispatch-prompts/x.md')`).
 * These become DATA_ROOT-relative lookups instead of machine-specific paths.
 */
function rewriteAbsoluteStrings(text, destAbs, layer) {
  const relCore = importSpecifier(destAbs, path.join(DST, 'src', 'core', 'paths.js'));
  const need = relCore.startsWith('.') ? relCore : './' + relCore;
  let out = text;

  // `require('fs').readFileSync('C:/Users/wn/.cursor/controller-loop/<rest>'`
  // Must become a TEMPLATE LITERAL so the ${...} expression is evaluated.
  out = out.replace(
    /(['"])([A-Za-z]:[/\\]Users[/\\]wn[/\\]\.cursor[/\\]controller-loop[/\\])([^'"`]+)\1/g,
    (_m, _q, _abs, rest) => {
      const norm = rest.replace(/\\/g, '/');
      rewrites.push({ file: rel(destAbs), kind: 'abs-string', from: norm, to: `DATA_ROOT/${norm}` });
      return "`${require('" + need + "').DATA_ROOT}/" + norm.replace(/\//g, path.sep) + "`";
    }
  );

  // `path.join('C:/Users/wn/.cursor/controller-loop', '<rest>')`
  out = out.replace(
    /path\.join\(\s*(['"])[A-Za-z]:[/\\]Users[/\\]wn[/\\]\.cursor[/\\]controller-loop\1\s*,\s*([^)]+)\)/g,
    (_m, q, rest) => {
      rewrites.push({ file: rel(destAbs), kind: 'abs-join', from: 'controller-loop', to: `DATA_ROOT, ${rest}` });
      return `path.join(require('${need}').DATA_ROOT, ${rest})`;
    }
  );

  if (out !== text) {
    rewrites.push({ file: rel(destAbs), kind: 'abs-string-fix' });
  }
  return out;
}

/**
 * Rewrite relative `require('./x')` specifiers so they keep pointing at the
 * right module after the folder restructure.
 */
function rewriteRequires(text, destAbs, map, srcRel) {
  // The specifier may point up (`../x`) or down (`./x`) relative to the source
  // file. Both forms are resolved against the SOURCE location, because the
  // require() call was authored there.
  const srcDir = path.posix.dirname(srcRel.split(path.sep).join('/'));
  let out = text.replace(/require\(\s*'(\.\.?\/[^']+)'\s*\)/g, (m, target) => {
    if (/\.json$/.test(target)) return m;
    // Resolve the target against the original source directory.
    const resolved = path.posix.normalize(path.posix.join(srcDir, target));
    const withExt = resolved.endsWith('.js') ? resolved : `${resolved}.js`;
    const newTarget = map.get(withExt) || map.get(resolved);
    if (!newTarget) return m;
    const abs = path.join(DST, newTarget);
    const spec = importSpecifier(destAbs, abs);
    rewrites.push({ file: rel(destAbs), kind: 'require', from: target, to: spec });
    return `require('${spec}')`;
  });
  return out;
}

// ---------------------------------------------------------------------------
// 4. Execute the migration
// ---------------------------------------------------------------------------

// 4a. core/paths.js
writeFile(path.join(DST, 'src', 'core', 'paths.js'), PATHS_MODULE);
copied.push({ from: '(new)', to: 'src/core/paths.js' });

// 4b. code files
for (const [srcRel, dstRel] of fileMap) {
  const srcAbs = path.join(SRC, srcRel);
  if (!fs.existsSync(srcAbs)) { skipped.push({ file: srcRel, reason: 'source missing' }); continue; }
  const dstAbs = path.join(DST, dstRel);

  const ext = path.extname(srcRel).toLowerCase();
  if (ext === '.js' || ext === '.cjs') {
    let text = fs.readFileSync(srcAbs, 'utf8');
    text = rewriteRequires(text, dstAbs, fileMap, srcRel);
    text = rewriteAbsoluteStrings(text, dstAbs, dstRel);
    text = rewriteJs(text, dstAbs, fileMap);
    writeFile(dstAbs, text);
    copied.push({ from: srcRel, to: dstRel, sha256: sha256(srcAbs) });
  } else if (ext === '.ps1') {
    let text = fs.readFileSync(srcAbs, 'utf8');
    text = rewritePs1(text, dstAbs);
    writeFile(dstAbs, text);
    copied.push({ from: srcRel, to: dstRel, sha256: sha256(srcAbs) });
  } else {
    copyBinary(srcAbs, dstAbs);
  }
}

// 4c. documentation
for (const [srcRel, dstRel] of Object.entries(DOC_MAP)) {
  const srcAbs = path.join(SRC, srcRel);
  if (!fs.existsSync(srcAbs)) { skipped.push({ file: srcRel, reason: 'source missing' }); continue; }
  const dstAbs = path.join(DST, dstRel);
  if (/\.md$|\.txt$|\.json$/i.test(srcRel)) {
    let text = fs.readFileSync(srcAbs, 'utf8');
    text = text.replace(/C:\\Users\\wn\\\.cursor\\controller-loop/g, 'C:\\Users\\wn\\.cursor\\controller-loop');
    writeFile(dstAbs, text);
  } else {
    copyBinary(srcAbs, dstAbs);
  }
  copied.push({ from: srcRel, to: dstRel });
}

// 4d. governance-control/* -> docs/governance/governance-control/
const gcSrc = path.join(SRC, 'governance-control');
if (fs.existsSync(gcSrc)) {
  for (const e of fs.readdirSync(gcSrc, { withFileTypes: true })) {
    if (!e.isFile()) continue;
    copyBinary(path.join(gcSrc, e.name), path.join(DST, 'docs', 'governance', 'governance-control', e.name));
  }
}

// 4e. gemini-collaboration-archive/* -> docs/history/gemini-collaboration-archive/
const gemSrc = path.join(SRC, GEMINI_PREFIX);
if (fs.existsSync(gemSrc)) {
  const walk = (dir, subPath) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      const r = subPath ? `${subPath}/${e.name}` : e.name;
      if (e.isDirectory()) walk(abs, r);
      else if (e.name === 'build_archive.py') {
        // The archive builder now lives INSIDE the archive it builds:
        // point it at its own location instead of the old absolute path.
        const dstAbs = path.join(DST, 'docs', 'history', 'gemini-collaboration-archive', 'package', e.name);
        let text = fs.readFileSync(abs, 'utf8');
        text = text.replace(
          /root\s*=\s*Path\(r"[A-Za-z]:[/\\][^"]*controller-loop[/\\]docs[/\\]gemini-collaboration-archive"\)/g,
          'root = Path(__file__).resolve().parent.parent'
        );
        writeFile(dstAbs, text);
        rewrites.push({ file: rel(dstAbs), kind: 'py-root', from: 'controller-loop/docs/gemini-collaboration-archive', to: '__file__-relative' });
        copied.push({ from: `${GEMINI_PREFIX}${r}`, to: 'docs/history/gemini-collaboration-archive/package/build_archive.py' });
      } else {
        copyBinary(abs, path.join(DST, 'docs', 'history', 'gemini-collaboration-archive', r));
      }
    }
  };
  walk(gemSrc, '');
}

// ---------------------------------------------------------------------------
// 5. Report
// ---------------------------------------------------------------------------

const lines = [];
lines.push('# 迁移映射报告 (controller-loop -> Multiagent_Loop)');
lines.push('');
lines.push(`- 生成时间: ${new Date().toISOString()}`);
lines.push(`- 源目录: \`${SRC}\` (**只读**, 未修改)`);
lines.push(`- 目标目录: \`${DST}\``);
lines.push(`- 迁移文件数: ${copied.length}`);
lines.push(`- 路径重写条目: ${rewrites.length}`);
lines.push(`- 跳过: ${skipped.length}`);
lines.push('');
lines.push('## 已迁移');
lines.push('');
lines.push('| 源路径 | 目标路径 |');
lines.push('|---|---|');
for (const c of copied.sort((a, b) => a.to.localeCompare(b.to))) {
  lines.push(`| \`${c.from}\` | \`${c.to}\` |`);
}
lines.push('');
lines.push('## 路径重写');
lines.push('');
lines.push('| 文件 | 类型 | 说明 |');
lines.push('|---|---|---|');
for (const r of rewrites) {
  const extra = r.from ? ` \`${r.from}\` -> \`${r.to}\`` : '';
  lines.push(`| \`${r.file}\` | ${r.kind} |${extra} |`);
}
lines.push('');
lines.push('## 跳过');
lines.push('');
lines.push('| 文件 | 原因 |');
lines.push('|---|---|');
for (const s of skipped) lines.push(`| \`${s.file}\` | ${s.reason} |`);
lines.push('');

writeFile(path.join(DST, 'docs', 'migration', 'MIGRATION_MAP.md'), lines.join('\n'));

console.log(`copied=${copied.length} rewrites=${rewrites.length} skipped=${skipped.length}`);
if (DRY_RUN) console.log('DRY RUN - nothing written');
