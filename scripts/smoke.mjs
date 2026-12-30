/*
 * Installs the package in a VS Code of its own and sees whether it starts and runs a test.
 * `VSCODE` may name a VS Code to use instead of the oldest one that is supported.
 */
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { downloadAndUnzipVSCode, resolveCliPathFromVSCodeExecutablePath, runTests } from '@vscode/test-electron';

const { name, publisher, version, engines } = JSON.parse(await readFile('package.json', 'utf8'));
const vsix = resolve(`${name}-${version}.vsix`);
const vscode = process.env.VSCODE || (await downloadAndUnzipVSCode(engines.vscode.replace('^', '')));

// Not in the project, because its path would be too long for a socket on macOS.
const folder = await mkdtemp(join(tmpdir(), 'cf-'));
try {
  const write = async (path, content) => {
    await mkdir(join(folder, path, '..'), { recursive: true });
    await writeFile(join(folder, path), typeof content === 'string' ? content : JSON.stringify(content));
    return join(folder, path);
  };
  // Nothing here may go online: everything there is to know about the problem is in the folder already.
  await write('user/User/settings.json', { 'http.proxy': 'http://127.0.0.1:9', 'http.proxySupport': 'override', 'telemetry.telemetryLevel': 'off' });
  const contest = 'work/4 Round #1 (Div. 1)';
  const marker = join(folder, contest, 'input.txt');
  const solution = await write(`${contest}/A.js`, `const fs = require('fs');\nfs.writeFileSync(__dirname + '/input.txt', fs.readFileSync(0));\n`);
  await write(`${contest}/A. Test.problem`, 'https://codeforces.com/contest/4/problem/A\n');
  await write('work/.codeforces/cache/4/A.html', '<p>Test</p>');
  await write('work/.codeforces/cache/4/A.json', { contestId: 4, index: 'A', name: 'Test', timeLimitMs: 9000, samples: [{ id: 'a', input: '21\n', expected: '' }] });
  await write('work/.codeforces/tests/4/A.json', { name: 'Test', source: '4 Round #1 (Div. 1)/A.js', tests: [] });

  const profile = [`--user-data-dir=${join(folder, 'user')}`, `--extensions-dir=${join(folder, 'extensions')}`];
  const windows = process.platform === 'win32';
  const quoted = text => (windows ? `"${text}"` : text);
  const cli = resolveCliPathFromVSCodeExecutablePath(vscode);
  const installed = spawnSync(quoted(cli), [...profile, '--install-extension', vsix].map(quoted), { stdio: 'inherit', shell: windows });
  if (installed.status !== 0) throw new Error('The package could not be installed.');

  await runTests({
    vscodeExecutablePath: vscode,
    extensionDevelopmentPath: resolve('test/smoke'),
    extensionTestsPath: resolve('test/smoke/index.cjs'),
    extensionTestsEnv: { SMOKE: JSON.stringify({ id: `${publisher}.${name}`, solution, marker }) },
    launchArgs: [join(folder, 'work'), ...profile],
  });
} catch (error) {
  console.error(error);
  process.exitCode = 1;
  for (const path of await readdir(join(folder, 'user', 'logs'), { recursive: true }).catch(() => [])) {
    if (/exthost\.log$/.test(path)) console.error(await readFile(join(folder, 'user', 'logs', path), 'utf8'));
  }
} finally {
  await rm(folder, { recursive: true, force: true, maxRetries: 10 }).catch(() => {});
}
