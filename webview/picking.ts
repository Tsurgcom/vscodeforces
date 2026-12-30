import type { PickedProblems } from '../src/messages';
import { type Selection, move, select, selectAll, selectOne } from './selection';

/** Mouse and keyboard for the lists of problems, as in VS Code's own lists. */

const isMac = navigator.platform.startsWith('Mac');
const isCommand = (event: KeyboardEvent | MouseEvent) => (isMac ? event.metaKey : event.ctrlKey);

/** Whether a click is a plain one, which also opens the row. */
export const isPlain = (event: MouseEvent) => !event.shiftKey && !isCommand(event);

/** For `mousedown`, so that the list knows its current row before it gets the keyboard. */
export function press(list: Selection, key: string, event: MouseEvent): Selection {
  // For the context menu, which leaves the selection alone.
  if (event.button || (isMac && event.ctrlKey)) return { ...list, current: key, anchor: key };
  return select(list, key, event.shiftKey ? 'range' : isCommand(event) ? 'toggle' : 'one');
}

/** The selection after a key, or nothing if the key has another meaning. `page` is the number of rows in view. */
export function type(list: Selection, event: KeyboardEvent, page: number): Selection | undefined {
  const { key, shiftKey } = event;
  if (isCommand(event)) {
    if (key.toLowerCase() === 'a' && !shiftKey) {
      // Or VS Code also selects all text of the page.
      event.stopPropagation();
      return selectAll(list);
    }
    return key === 'Enter' && shiftKey && list.current !== undefined ? select(list, list.current, 'toggle') : undefined;
  }
  if (key === 'Escape') return selectOne(list);
  const steps: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page, Home: -Infinity, End: Infinity };
  return key in steps ? move(list, steps[key], shiftKey) : undefined;
}

/** The list that had the keyboard last. After a menu or a dialog, VS Code only gives it back to the page as a whole. */
let left: HTMLElement | undefined;
document.addEventListener('focusout', ({ target, relatedTarget }) => {
  left = !relatedTarget && target instanceof HTMLElement && target.matches('.list') ? target : undefined;
});
window.addEventListener('focus', () => document.activeElement === document.body && left?.focus({ preventScroll: true }));

export const isRemoval = (event: KeyboardEvent) => event.key === 'Delete' || (isMac && event.metaKey && event.key === 'Backspace');

const describe = (list: HTMLElement, picked: PickedProblems) => {
  list.dataset.vscodeContext = JSON.stringify({ webviewSection: 'problems', preventDefaultContextMenuItems: true, ...picked });
};
const openAt = (list: HTMLElement, clientX: number, clientY: number) => list.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX, clientY }));

/**
 * Gives VS Code what its context menu is about, for `contextmenu` events of a list. That is only worked out
 * now, because the selection may be thousands of rows. `about` gets the element that was clicked, or nothing
 * if the menu was asked for by a key, and then `current` finds the row that the menu goes to.
 */
export function offerMenu(event: MouseEvent, about: (clicked?: Element) => PickedProblems | undefined, current: () => Element | null) {
  // Our own, from below.
  if (!event.isTrusted) return;
  const list = event.currentTarget as HTMLElement;
  const isByKey = event.target === list && event.button !== 2;
  const picked = about(isByKey ? undefined : (event.target as Element));
  if (picked) describe(list, picked);
  if (picked && !isByKey) return;
  event.preventDefault();
  const row = picked && current()?.getBoundingClientRect();
  if (row) openAt(list, row.left + 30, row.bottom);
}

/** Opens the same menu below a button. */
export function openMenu(list: HTMLElement, picked: PickedProblems, button: Element) {
  const { left, bottom } = button.getBoundingClientRect();
  describe(list, picked);
  openAt(list, left, bottom + 2);
}
