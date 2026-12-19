'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { collectCommandInventory } = require('./extension.js');

test('read-only inventory includes matching command ids and candidate presence', async () => {
  let calls = 0;
  const vscode = {
    commands: {
      async getCommands(filterInternal) {
        calls += 1;
        assert.equal(filterInternal, false);
        return [
          'composer.newAgentChat',
          'workbench.action.chat.open',
          'workbench.action.chat.submit',
          'editor.action.formatDocument',
          '_cursor.internal.agent.start'
        ];
      }
    },
    env: { appName: 'Cursor' },
    version: '1.99.0',
    workspace: { workspaceFolders: [{ name: 'fixture-workspace', uri: { fsPath: 'SECRET_PATH' } }] }
  };

  const result = await collectCommandInventory(vscode);
  assert.equal(calls, 1);
  assert.equal(result.host.app_name, 'Cursor');
  assert.equal(result.host.workspace_folder_count, 1);
  assert.deepEqual(result.host.workspace_names, ['fixture-workspace']);
  assert.equal(JSON.stringify(result).includes('SECRET_PATH'), false);
  assert.deepEqual(result.enumeration.candidate_presence, {
    'composer.newAgentChat': true,
    'composer.startGeneration': false,
    'workbench.action.chat.open': true,
    'workbench.action.chat.submit': true
  });
  assert.deepEqual(result.enumeration.matching_commands, [
    '_cursor.internal.agent.start',
    'composer.newAgentChat',
    'workbench.action.chat.open',
    'workbench.action.chat.submit'
  ]);
  assert.deepEqual(result.enumeration.executed_commands, []);
});

test('activation enumerates without executing or showing UI', async () => {
  let registered;
  let shown = 0;
  let invokedCommands = 0;
  const outputLines = [];
  const vscode = {
    commands: {
      async getCommands() { return ['composer.newAgentChat']; },
      registerCommand(id, handler) { registered = { id, handler }; return { dispose() {} }; },
      async executeCommand() { invokedCommands += 1; }
    },
    env: { appName: 'Cursor' },
    version: '1.99.0',
    workspace: { workspaceFolders: [] },
    window: {
      createOutputChannel() {
        return {
          clear() {},
          appendLine(line) { outputLines.push(line); },
          show() { shown += 1; },
          dispose() {}
        };
      }
    }
  };
  const context = { subscriptions: [] };

  const { activate } = require('./extension.js');
  activate(context, vscode);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(registered.id, 'multiagentLoopCursorProbe.enumerateCommands');
  assert.equal(context.subscriptions.length, 2);
  assert.equal(outputLines.length, 1);
  assert.equal(shown, 0);
  assert.equal(invokedCommands, 0);
  assert.deepEqual(JSON.parse(outputLines[0]).enumeration.executed_commands, []);
});
