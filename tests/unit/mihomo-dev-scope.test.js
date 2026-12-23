'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { inspectMihomo, planDevOverlay } = require('../../src/dev-env/mihomo-dev-scope.js');

test('read-only Mihomo status returns counts and never exposes proxy/group names', async () => {
  const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
  const responses = {
    '/version': { version: 'v1.19.33' },
    '/configs': { mode: 'rule', secret: 'must-not-escape' },
    '/proxies': { proxies: {
      'PRIVATE-GROUP-NAME': { name: 'PRIVATE-GROUP-NAME', type: 'Fallback', all: ['secret node'] },
      'MAL-DEV-PROXY': { name: 'MAL-DEV-PROXY', type: 'Selector', all: [] },
      'current-node': { name: 'current-node', type: 'SS', all: undefined }
    } },
    '/rules': { rules: [{ type: 'DOMAIN-SUFFIX', proxy: 'MAL-DEV-PROXY' }] }
  };
  const result = await inspectMihomo(pipe, { getJson: async (_pipe, endpoint) => responses[endpoint],
    now: () => '2026-12-23T15:00:00.000Z' });
  assert.equal(result.ok, true);
  assert.equal(result.version, 'v1.19.33');
  assert.equal(result.group_summary.groups_total, 2);
  assert.equal(result.group_summary.development_group_count, 1);
  assert.equal(result.development_target_rule_count, 1);
  assert.equal(JSON.stringify(result).includes('PRIVATE-GROUP-NAME'), false);
  assert.equal(JSON.stringify(result).includes('must-not-escape'), false);
  const planning = await inspectMihomo(pipe, { includeGroupNames: true,
    getJson: async (_pipe, endpoint) => responses[endpoint], now: () => '2026-12-23T15:00:00.000Z' });
  assert.deepEqual(planning.planning_groups, [
    { name: 'PRIVATE-GROUP-NAME', type: 'Fallback' }, { name: 'MAL-DEV-PROXY', type: 'Selector' }
  ]);
});

test('invalid or missing production pipe and unreadable API fail closed', async () => {
  assert.equal((await inspectMihomo('\\\\.\\pipe\\other')).code, 'MIHOMO_PRODUCTION_PIPE_ID_INVALID');
  const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
  const failed = await inspectMihomo(pipe, { getJson: async () => { throw Object.assign(new Error(), { code: 'PIPE_TIMEOUT' }); } });
  assert.deepEqual({ ok: failed.ok, code: failed.code, error_code: failed.error_code },
    { ok: false, code: 'MIHOMO_READ_ONLY_QUERY_FAILED', error_code: 'PIPE_TIMEOUT' });
});

test('dry-run creates only explicit domain routes and non-direct known group candidates', () => {
  const snapshot = { ok: true, mode: 'rule' };
  const result = planDevOverlay(snapshot, { group_name: 'MAL-DEV-PROXY',
    domain_suffixes: ['github.com', 'registry.npmjs.org'],
    available_groups: [{ name: 'CURRENT-AUTO', type: 'URLTest' }, { name: 'BACKUP', type: 'Fallback' }],
    fallback_candidates: ['CURRENT-AUTO', 'BACKUP'] });
  assert.equal(result.code, 'DEV_OVERLAY_DRY_RUN_ONLY');
  assert.equal(result.applies, false);
  assert.match(result.overlay, /type: fallback/);
  assert.match(result.overlay, /DOMAIN-SUFFIX,github\.com,MAL-DEV-PROXY/);
  assert.match(result.overlay, /DOMAIN-SUFFIX,registry\.npmjs\.org,MAL-DEV-PROXY/);
  assert.doesNotMatch(result.overlay, /DIRECT/);
});

test('dry-run refuses broad, unknown, reserved, and unscoped proxy changes', () => {
  const snapshot = { ok: true, mode: 'rule' };
  const common = { group_name: 'MAL-DEV-PROXY', domain_suffixes: ['github.com'],
    available_groups: [{ name: 'CURRENT-AUTO', type: 'URLTest' }] };
  assert.equal(planDevOverlay(snapshot, { ...common, domain_suffixes: [] }).code, 'DEV_DOMAIN_SCOPE_REQUIRED');
  assert.equal(planDevOverlay(snapshot, { ...common, domain_suffixes: ['*'] }).code,
    'DEV_DOMAIN_SCOPE_INVALID_OR_DUPLICATE');
  assert.equal(planDevOverlay(snapshot, { ...common, fallback_candidates: ['DIRECT'] }).code,
    'DEV_FALLBACK_CANDIDATE_INVALID');
  assert.equal(planDevOverlay(snapshot, { ...common, fallback_candidates: ['UNKNOWN'] }).code,
    'DEV_FALLBACK_CANDIDATE_INVALID');
  assert.equal(planDevOverlay(snapshot, { ...common, fallback_candidates: ['CURRENT-AUTO'],
    available_groups: [{ name: 'MAL-DEV-PROXY', type: 'Selector' }] }).code, 'DEV_GROUP_ALREADY_EXISTS');
  assert.equal(planDevOverlay({ ok: true, mode: 'global' }, { ...common, fallback_candidates: ['CURRENT-AUTO'] }).code,
    'DEV_OVERLAY_REQUIRES_VERIFIED_RULE_MODE');
});
