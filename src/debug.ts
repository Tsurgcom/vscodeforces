import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import * as vscode from 'vscode';
import { type Target, debugCompile, debuggersFor, pickDebugger, withOverride } from './debuggers';
import { javaClasses } from './java';
import type { Language } from './languages';
import { build } from './runner';

/** Marks our debug sessions, with the folder of the input. */
const MARK = '__codeforcesDebug';

/** Runs a solution on one test in the debugger the user has. */
export class TestDebugger implements vscode.Disposable {
  private session?: vscode.DebugSession;
  private readonly disposables: vscode.Disposable[];

  constructor(
    private readonly helpers: string,
    private readonly buildRoot: string,
  ) {
    this.disposables = [
      vscode.debug.onDidStartDebugSession(session => {
        if (session.configuration[MARK] && !session.parentSession) this.session = session;
      }),
      vscode.debug.onDidTerminateDebugSession(session => {
        if (this.session === session) this.session = undefined;
        // Some debuggers start a second session with the same settings. The first one ends last.
        const folder = session.configuration[MARK];
        if (folder && !session.parentSession) void rm(folder, { recursive: true, force: true });
      }),
    ];
  }

  dispose() {
    for (const disposable of this.disposables) disposable.dispose();
  }

  async start(name: string, file: string, language: Language, input: string) {
    const own = Boolean(language.debug?.type);
    const debuggers = debuggersFor(file);
    const chosen = own ? undefined : await pickDebugger(file, id => vscode.extensions.getExtension(id) !== undefined);
    if (!own && !chosen) {
      if (!debuggers.length) throw new Error(`There is no debugger set up for ${language.name}. Add "debug" to it in codeforces.languages.`);
      // Not waited for, or the view would look busy for as long as the message is up.
      return void this.suggest(language, debuggers);
    }

    const source = await readFile(file, 'utf8');
    // The same build as for the tests, except that nothing is optimized away.
    const { command, out, outDir } = await this.build(language, file, source);
    const folder = await mkdtemp(join(tmpdir(), 'codeforces-debug-'));
    // Through a Uri, because VS Code writes Windows drive letters its own way.
    const { fsPath } = vscode.Uri.file(file);
    const target: Target = {
      file,
      command,
      out,
      outDir,
      mainClass: javaClasses(source).main,
      input: join(folder, 'input'),
      helpers: this.helpers,
      pause: !vscode.debug.breakpoints.some(point => point.enabled && (!(point instanceof vscode.SourceBreakpoint) || point.location.uri.fsPath === fsPath)),
    };
    await writeFile(target.input, input);
    const settings = withOverride(chosen?.settings(target), language, target);
    if (this.session) await vscode.debug.stopDebugging(this.session);
    const started = await vscode.debug.startDebugging(undefined, {
      name: `${basename(file)}, ${name}`,
      request: 'launch',
      cwd: dirname(file),
      ...settings,
      [MARK]: folder,
    });
    if (!started) await rm(folder, { recursive: true, force: true });
  }

  private async build(language: Language, file: string, source: string) {
    if (!language.compile?.length) {
      const { command } = await build(language, file, this.buildRoot);
      return { command, out: '', outDir: '' };
    }
    const compile = debugCompile(file, language.compile, this.helpers, source);
    const built = await build({ ...language, compile, run: ['${out}', '${outDir}', ...language.run] }, file, this.buildRoot);
    const [out, outDir, ...command] = built.command;
    return { command, out, outDir };
  }

  private async suggest(language: Language, debuggers: { extension: string; name: string }[]) {
    const show = 'Show Extension';
    const names = debuggers.map(({ name }) => name).join(' or ');
    if ((await vscode.window.showWarningMessage(`Debugging ${language.name} needs the extension ${names}.`, show)) !== show) return;
    await vscode.commands.executeCommand('workbench.extensions.search', debuggers.map(({ extension }) => `@id:${extension}`).join(' '));
  }
}
