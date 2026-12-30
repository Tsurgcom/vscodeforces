import { build, context } from 'esbuild';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';

const production = process.argv.includes('--production');
const common = { bundle: true, minify: production, sourcemap: production ? false : 'linked', logLevel: 'warning' };

if (process.argv.includes('--tests')) {
  const files = (await readdir('test')).filter(f => f.endsWith('.test.ts')).map(f => `test/${f}`);
  await rm('dist-test', { recursive: true, force: true });
  await build({ ...common, entryPoints: files, outdir: 'dist-test', platform: 'node', format: 'cjs' });
  process.exit();
}

await rm('dist', { recursive: true, force: true });
await mkdir('dist/codicons', { recursive: true });
await Promise.all([
  cp('node_modules/@vscode/codicons/dist/codicon.css', 'dist/codicons/codicon.css'),
  cp('node_modules/@vscode/codicons/dist/codicon.ttf', 'dist/codicons/codicon.ttf'),
]);

// The licences of what ends up in the package ask to be passed on with it.
const parts = { katex: ['LICENSE'], preact: ['LICENSE'], dompurify: ['LICENSE'], '@vscode/codicons': ['LICENSE', 'LICENSE-CODE'] };
const notices = Object.entries(parts).flatMap(([name, files]) => files.map(async file => `${name}\n\n${await readFile(`node_modules/${name}/${file}`, 'utf8')}`));
// The fonts of KaTeX have a licence of their own, which its package only mentions inside the fonts.
notices.push(readFile('scripts/katex-fonts-license.txt', 'utf8').then(text => `KaTeX fonts\n\n${text}`));
await writeFile('dist/ThirdPartyNotices.txt', (await Promise.all(notices)).join(`\n${'-'.repeat(80)}\n\n`));

const configs = [
  { ...common, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js', platform: 'node', format: 'cjs', target: 'node20', external: ['vscode'] },
  { ...common, entryPoints: ['page/page.ts'], outfile: 'dist/page.js', platform: 'browser', format: 'iife', globalName: 'CodeforcesPage', target: 'chrome128', sourcemap: false },
  {
    ...common,
    entryPoints: ['webview/solve.tsx', 'webview/problems.tsx', 'webview/statement.tsx', 'webview/contest.tsx'],
    outdir: 'dist',
    platform: 'browser',
    format: 'iife',
    target: 'chrome128',
    loader: { '.woff2': 'file', '.woff': 'empty', '.ttf': 'empty' },
    assetNames: 'fonts/[name]',
  },
];

if (process.argv.includes('--watch')) {
  for (const config of configs) await (await context({ ...config, logLevel: 'info' })).watch();
} else {
  await Promise.all(configs.map(config => build(config)));
}
