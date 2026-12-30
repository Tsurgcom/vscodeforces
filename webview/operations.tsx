import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import type { PickedProblems, ProblemsAction } from '../src/messages';
import { type Selection, select } from './selection';
import { Icon, IconButton } from './shared';

/** What can be done with the selected rows of a list, or with all of them. */

/** Keeps track of whether the user is picking rows. Opening a single one also selects it, which is no reason to offer anything. */
export function useChoosing(list: Selection, change: (list: Selection) => void) {
  const [isMarked, setMarked] = useState(false);
  const isChoosing = list.selected.size > 1 || (isMarked && list.selected.size > 0);
  const check = (key: string, isRange = false) => {
    change(select(list, key, isRange ? 'range' : isChoosing ? 'toggle' : 'one'));
    setMarked(true);
  };
  return { isChoosing, check, setMarked };
}

/** Takes no room of its own. The keyboard has other ways to select. */
export const CheckBox = ({ name, checked, onCheck }: { name: string; checked: boolean; onCheck: (isRange: boolean) => void }) => (
  <button
    class="check"
    role="checkbox"
    aria-checked={checked}
    aria-label={`Select ${name}`}
    tabIndex={-1}
    onMouseDown={e => {
      // The list keeps the keyboard.
      e.preventDefault();
      e.stopPropagation();
    }}
    onClick={e => {
      e.stopPropagation();
      onCheck(e.shiftKey);
    }}
  >
    <span class="box">{checked && <Icon name="check" />}</span>
  </button>
);

export const Count = ({ count, onClear }: { count: number; onClear: () => void }) => (
  <div class="count">
    <IconButton icon="close" label="Clear selection" onClick={onClear} />
    <span role="status">{count.toLocaleString('en')} selected</span>
  </div>
);

/** Buttons of one size in a row. */
export const Toolbar = ({ label, children }: { label: string; children: ComponentChildren }) => (
  <div class="toolbar" role="toolbar" aria-label={label}>
    {children}
  </div>
);

interface ProblemToolsProps {
  picked: PickedProblems;
  /** These are all there are, because none are selected. */
  isAll?: boolean;
  send: (message: ProblemsAction) => void;
  /** Opens the menu, which has the rest. */
  onMenu: (button: Element) => void;
}

export function ProblemTools({ picked, isAll, send, onMenu }: ProblemToolsProps) {
  const { problems: ids, toStart, submittable, saved } = picked;
  const them = ids.length === 1 ? '1 problem' : `${isAll ? 'all ' : ''}${ids.length.toLocaleString('en')} problems`;
  return (
    <Toolbar label={isAll ? 'All problems' : 'Selected problems'}>
      {!isAll && <IconButton icon="link-external" label={`Open ${them} in Codeforces`} onClick={() => send({ type: 'browse', ids })} />}
      <IconButton icon="code" label={`Start solving ${them}`} disabled={!toStart.length} onClick={() => send({ type: 'start', ids: toStart })} />
      <IconButton icon="cloud-download" label={`Load ${them}`} onClick={() => send({ type: 'load', ids })} />
      <IconButton icon={saved ? 'star-full' : 'star-empty'} label={saved ? `Remove ${them} from Saved` : `Save ${them}`} onClick={() => send({ type: 'save', ids })} />
      {!isAll && (
        <IconButton
          icon="cloud-upload"
          label={submittable.length ? `Submit ${submittable.length === 1 ? '1 solution' : `${submittable.length} solutions`}` : 'Nothing to submit'}
          disabled={!submittable.length}
          onClick={() => send({ type: 'submit', ids: submittable })}
        />
      )}
      <IconButton icon="ellipsis" label="More actions" onClick={e => onMenu(e.currentTarget as Element)} />
    </Toolbar>
  );
}
