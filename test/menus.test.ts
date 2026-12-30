import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { shortName } from '../src/titles';

interface Item {
  command?: string;
  submenu?: string;
  when?: string;
}

test('menus only offer what there is', async () => {
  const { contributes } = JSON.parse(await readFile('package.json', 'utf8'));
  const commands = contributes.commands.map(({ command }: { command: string }) => command);
  assert.equal(new Set(commands).size, commands.length, 'no command twice');
  const submenus = contributes.submenus.map(({ id }: { id: string }) => id);
  const source = await readFile('src/studio.ts', 'utf8');
  for (const [menu, items] of Object.entries<Item[]>(contributes.menus)) {
    for (const { command, submenu } of items) {
      assert.ok(command ? commands.includes(command) : submenus.includes(submenu), `${command ?? submenu} in ${menu}`);
    }
  }
  for (const id of submenus) assert.ok(contributes.menus[id]?.length, id);
  const inQuestion = [...contributes.menus['webview/context'].filter(({ when }: Item) => when?.includes("'question'")), ...submenus.flatMap((id: string) => contributes.menus[id])];
  for (const { command } of inQuestion) if (command) assert.ok(source.includes(`command('${command.replace('codeforces.', '')}'`), command);
});

test('the menu of a question goes by what its page says', async () => {
  const { contributes } = JSON.parse(await readFile('package.json', 'utf8'));
  const messages = await readFile('src/messages.ts', 'utf8');
  const known = /interface QuestionMenu \{([^}]*)\}/.exec(messages)![1];
  for (const { when } of contributes.menus['webview/context'] as Item[]) {
    if (!when?.includes("'question'")) continue;
    for (const [, key] of when.matchAll(/&& !?(\w+)/g)) assert.match(known, new RegExp(`\\b${key}: boolean`), key);
  }
});

test('names of contests lose what they have in common', () => {
  assert.equal(shortName('Codeforces Round 1070 (Div. 1 + Div. 2)'), 'Round 1070 (Div. 1 + Div. 2)');
  assert.equal(shortName('Educational Codeforces Round 190 (Rated for Div. 2)'), 'Educational Round 190 (Div. 2)');
  assert.equal(shortName('Codeforces Global Round 30 (Div. 1 + Div. 2)'), 'Global Round 30 (Div. 1 + Div. 2)');
  assert.equal(shortName('2026 ICPC World Finals'), '2026 ICPC World Finals');
  assert.equal(shortName('CodeTON Round 9 (Div. 1 + Div. 2, Rated, Prizes!)'), 'CodeTON Round 9 (Div. 1 + Div. 2, Rated, Prizes!)');
});
