'use strict';

const COMMAND_ID = 'multiagentLoopCursorProbe.enumerateCommands';
const SIGNAL = /(agent|composer|chat|model|plan|workbench\.action\.chat)/i;
const CANDIDATES = [
  'composer.newAgentChat',
  'composer.startGeneration',
  'workbench.action.chat.open',
  'workbench.action.chat.submit'
];

async function collectCommandInventory(vscode) {
  const commands = await vscode.commands.getCommands(false);
  const matching = commands
    .filter((command) => SIGNAL.test(command))
    .sort((left, right) => left.localeCompare(right));

  return {
    schema_version: 1,
    captured_at: new Date().toISOString(),
    host: {
      app_name: vscode.env.appName,
      vscode_api_version: vscode.version,
      workspace_folder_count: vscode.workspace.workspaceFolders?.length || 0,
      workspace_names: (vscode.workspace.workspaceFolders || []).map((folder) => folder.name),
      agents_window_identity: 'NOT_EXPOSED_BY_VSCODE_EXTENSION_API'
    },
    enumeration: {
      filter_internal: false,
      total_command_count: commands.length,
      matching_command_count: matching.length,
      matching_commands: matching,
      candidate_presence: Object.fromEntries(
        CANDIDATES.map((candidate) => [candidate, commands.includes(candidate)])
      ),
      executed_commands: []
    }
  };
}

function activate(context, api) {
  const vscode = api || require('vscode');
  const output = vscode.window.createOutputChannel('Multiagent Loop Cursor Probe');

  async function enumerate() {
    const inventory = await collectCommandInventory(vscode);
    output.clear();
    output.appendLine(JSON.stringify(inventory, null, 2));
    return inventory;
  }

  context.subscriptions.push(output);
  context.subscriptions.push(vscode.commands.registerCommand(COMMAND_ID, async () => {
    await enumerate();
    output.show(true);
  }));

  // Startup collection makes no UI calls and invokes no Cursor command.
  void enumerate().catch((error) => {
    output.appendLine(JSON.stringify({
      schema_version: 1,
      error: String(error && error.message || error),
      executed_commands: []
    }));
  });
}

module.exports = { activate, collectCommandInventory, COMMAND_ID };
