// Runs inside VS Code, beside the packaged extension. See scripts/smoke.mjs.
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const vscode = require('vscode');

async function until(what, check) {
  for (const end = Date.now() + 60_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 100))) {
    const result = await check();
    if (result) return result;
  }
  assert.fail(`waited in vain until ${what}`);
}

exports.run = async () => {
  const { id, solution, marker } = JSON.parse(process.env.SMOKE);
  const extension = vscode.extensions.getExtension(id);
  assert.ok(extension, `${id} is installed`);
  await until('it activates by itself', () => extension.isActive);

  const registered = new Set(await vscode.commands.getCommands(true));
  const { commands } = extension.packageJSON.contributes;
  assert.deepEqual(commands.map(({ command }) => command).filter(command => !registered.has(command)), [], 'every command is registered');
  console.log(`${id} ${extension.packageJSON.version} is active in VS Code ${vscode.version} with ${commands.length} commands`);

  // The solution leaves a file behind when a test runs it.
  await vscode.window.showTextDocument(vscode.Uri.file(solution));
  const input = await until('a test runs the solution', async () => {
    await vscode.commands.executeCommand('codeforces.run');
    return readFile(marker, 'utf8').catch(() => undefined);
  });
  assert.equal(input.trim(), '21');
  console.log('A test of a solution has run');
};
