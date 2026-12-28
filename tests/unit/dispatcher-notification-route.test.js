'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  INFRA,
  LEARNING,
  messageRoute,
  registeredOriginalControllerRoute,
  agyGeminiControllerRoute,
  taskHandoffRoute
} = require('../../src/core/dispatcher-notification-route.js');

const CODEX_UUID = '01a2785c-625d-79a1-b728-68899efd09e7';
const AGY_UUID = '78fd4745-df10-4597-9ec6-b49e5490259d';
const CONV_UUID = '971a311e-f7aa-47d1-a3fb-39a9f1377734';

test('registeredOriginalControllerRoute preserves legacy routes and propagates valid controller_identity', () => {
  const registered = {
    codex_thread_id: CODEX_UUID,
    task_id: 'DOT-INFRA-311-CTRL-20261228',
    task_token: 'DOT_INFRA_311_CTRL_20261228',
    project_id: 'Multiagent_Loop',
    conversation_id: CONV_UUID,
    workspace_sha256: 'A'.repeat(64)
  };
  const codexIdentity = {
    logical_controller_id: 'ctrl:Multiagent_Loop:main',
    client_kind: 'codex',
    session_id: CODEX_UUID,
    controller_class: 'PROJECT_CONTROLLER',
    role_mode: 'EXECUTION_CONTROL'
  };
  const baseRecord = {
    schema_version: 1,
    kind: 'task_handoff',
    source: { role: 'dot', id: 'main-controller' },
    target: { role: 'sub_controller', id: CODEX_UUID },
    project_id: 'Multiagent_Loop',
    task_id: registered.task_id,
    registered_target: registered
  };

  // Legacy route without controller_identity stays valid
  const legacy = registeredOriginalControllerRoute(baseRecord);
  assert.equal(legacy.target_thread_id, CODEX_UUID);
  assert.equal(legacy.controller_identity, undefined);

  // Valid Codex controller_identity propagated
  const withCodex = taskHandoffRoute({ ...baseRecord, controller_identity: codexIdentity });
  assert.equal(withCodex.controller_identity.client_kind, 'codex');
  assert.equal(withCodex.target_thread_id, CODEX_UUID);

  // Valid AGY Gemini controller_identity + matching origin_controller propagated
  const agyIdentity = {
    logical_controller_id: 'ctrl:Multiagent_Loop:main',
    client_kind: 'agy-cli',
    session_id: AGY_UUID,
    controller_class: 'PROJECT_CONTROLLER',
    role_mode: 'EXECUTION_CONTROL',
    model: 'gemini-helium-high'
  };
  const withAgy = registeredOriginalControllerRoute(
    { ...baseRecord, controller_identity: agyIdentity, origin_controller: codexIdentity },
    { registered_target: registered, controller_identity: agyIdentity, origin_controller: codexIdentity }
  );
  assert.equal(withAgy.controller_identity.client_kind, 'agy-cli');
  assert.equal(withAgy.origin_controller.session_id, CODEX_UUID);

  // Negative: AGY without origin, AGY Claude, mismatched details, wrong session
  assert.equal(registeredOriginalControllerRoute({ ...baseRecord, controller_identity: agyIdentity }), null);
  assert.equal(registeredOriginalControllerRoute({
    ...baseRecord,
    controller_identity: { ...agyIdentity, model: 'claude-opus-5-5-medium' },
    origin_controller: codexIdentity
  }), null);
  assert.equal(registeredOriginalControllerRoute(
    { ...baseRecord, controller_identity: codexIdentity },
    { registered_target: registered, controller_identity: { ...codexIdentity, session_id: AGY_UUID } }
  ), null);
});

test('agyGeminiControllerRoute accepts verified AGY Gemini controller continuation and rejects invalid or cross-project records', () => {
  const origin = {
    logical_controller_id: 'ctrl:Multiagent_Loop:main',
    client_kind: 'codex',
    session_id: CODEX_UUID,
    controller_class: 'PROJECT_CONTROLLER',
    role_mode: 'EXECUTION_CONTROL'
  };
  const agy = {
    logical_controller_id: 'ctrl:Multiagent_Loop:main',
    client_kind: 'agy-cli',
    session_id: AGY_UUID,
    controller_class: 'PROJECT_CONTROLLER',
    role_mode: 'EXECUTION_CONTROL',
    model: 'gemini-4-hydrogen-high'
  };
  const record = {
    schema_version: 1,
    kind: 'system_event',
    source: { role: 'runner', id: 'cursor-hook-wake-consumer' },
    target: { role: 'sub_controller', id: AGY_UUID },
    project_id: 'Multiagent_Loop',
    task_id: 'DOT-INFRA-311-AGY-CONT-20261228',
    controller_identity: agy,
    origin_controller: origin,
    original_body: JSON.stringify({
      project_id: 'Multiagent_Loop',
      task_id: 'DOT-INFRA-311-AGY-CONT-20261228',
      task_token: 'DOT_INFRA_311_AGY_CONT_20261228',
      evidence_sha256: 'C'.repeat(64)
    })
  };
  const route = agyGeminiControllerRoute(record);
  assert.equal(route.route_kind, 'AGY_CLI_GEMINI_CONTROLLER');
  assert.equal(route.controller_identity.session_id, AGY_UUID);
  assert.equal(route.origin_controller.session_id, CODEX_UUID);

  // Wrong target session, Claude control, unregistered project, and wrong target role fail closed
  assert.equal(agyGeminiControllerRoute({ ...record, target: { role: 'sub_controller', id: CODEX_UUID } }), null);
  assert.equal(agyGeminiControllerRoute({ ...record, controller_identity: { ...agy, model: 'claude-sonnet-5-5-medium' } }), null);
  assert.equal(agyGeminiControllerRoute({ ...record, project_id: 'unknown-proj' }), null);
  assert.equal(agyGeminiControllerRoute({ ...record, target: { role: 'dot', id: AGY_UUID } }), null);
  assert.equal(messageRoute({ ...record, original_body: JSON.stringify({ project_id: 'Multiagent_Loop' }) }, LEARNING, 136), null);
});
