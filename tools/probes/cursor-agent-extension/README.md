# Cursor command inventory probe

This minimal extension uses only the documented VS Code Extension API. On activation it calls `vscode.commands.getCommands(false)` and reports command IDs whose names suggest Agent, Composer, Chat, Model, or Plan functionality. It never executes any discovered command, reads a prompt, changes a model/mode, or submits work.

The inventory includes `vscode.env.appName`, API version, workspace folder names, and candidate command presence. It deliberately omits full filesystem paths. The VS Code extension API does not expose whether the containing window is Cursor's Editor Window or Agents Window; that identity is recorded as unknown.

Cursor staff currently say VS Code extensions are not supported in the Agents Window and recommend the Editor Window when extensions are needed ([Cursor forum response](https://forum.cursor.com/t/extensions-in-agent-window/156603/4); [Agents Window extension status](https://forum.cursor.com/t/cursor-3-agents-window/156509/81)). This probe therefore cannot be treated as a route into an Agents Window session unless Cursor adds and documents that support.

To run the probe, install this folder through the Cursor Editor Window's supported extension development workflow and invoke **Multiagent Loop: Enumerate Cursor Commands (Read Only)** from the Command Palette. Extension support in the Agents Window must be checked separately; the Editor Window result cannot establish Agents Window control.

The unit test exercises the inventory formatter and activation path with a fake host. It does not prove extension activation in Cursor, command availability, command behavior, background dispatch, lifecycle delivery, or lock-screen operation. The Cursor TypeScript SDK is a separate local/cloud Agent runtime; it requires a Cursor API key and its local runtime still sends inference to hosted models. It does not attach to the current Agents Window session ([official SDK docs](https://cursor.com/docs/sdk/typescript)).
