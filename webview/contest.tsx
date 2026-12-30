import { render } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ContestMessage, ContestRow, ContestState, PickedProblems } from '../src/messages';
import { isPlain, isRemoval, offerMenu, openMenu, press, type } from './picking';
import { type Selection, follow, move, rowsOf, select, startWith, targets } from './selection';
import { Button, Icon, IconButton, Rating, Star, vscode } from './shared';
import './contest.css';

const send = (message: ContestMessage) => vscode.postMessage(message);

interface RowProps {
  problem: ContestRow;
  isSelected: boolean;
  isChecked: boolean;
  isCurrent: boolean;
  onPress: (event: MouseEvent) => void;
  onCheck: (event: MouseEvent) => void;
}

function Row({ problem, isSelected, isChecked, isCurrent, onPress, onCheck }: RowProps) {
  const { id, index, rating, solvedCount, status, tries, started, saved } = problem;
  const wrong = tries > 0 && `${tries} wrong ${tries === 1 ? 'try' : 'tries'}`;
  const progress = status !== 'solved' && (wrong || (started && 'Started'));
  const label = status === 'solved' ? 'Solved' : status === 'tried' ? 'Tried' : started ? 'Started' : 'Not started';
  return (
    <tr id={`row-${id}`} data-id={id} class={`${isSelected ? 'selected' : ''}${isCurrent ? ' current' : ''}`} role="row" aria-selected={isSelected} onMouseDown={onPress} onClick={e => isPlain(e) && send({ type: 'open', id })}>
      <td class={`state ${status ?? ''}`} role="gridcell">
        {/* In the margin, so that it takes no room. The keyboard has Space for it. */}
        <button
          class="check"
          role="checkbox"
          aria-checked={isChecked}
          aria-label={`Select ${index}`}
          tabIndex={-1}
          onMouseDown={e => {
            // The list keeps the keyboard.
            e.preventDefault();
            e.stopPropagation();
          }}
          onClick={e => {
            e.stopPropagation();
            onCheck(e);
          }}
        >
          <span class="box">{isChecked && <Icon name="check" />}</span>
        </button>
        <span role="img" aria-label={label} title={label}>
          <Icon name={status === 'solved' ? 'pass-filled' : status === 'tried' || started ? 'circle-large-filled' : 'circle-large'} />
        </span>
      </td>
      <td class="name" role="gridcell">
        {index}. {problem.name}
      </td>
      <td class="progress" role="gridcell">{progress}</td>
      {/* A button for this row alone, which must not also open or select it. Tab only goes to the one of the current row. */}
      <td class={`star${saved ? ' saved' : ''}`} role="gridcell" onMouseDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
        <Star saved={saved} tabIndex={isCurrent ? 0 : -1} onClick={() => send({ type: 'save', ids: [id] })} />
      </td>
      <td class="number" role="gridcell">{rating ? <Rating value={rating} /> : solvedCount !== undefined && <span title={`Solved by ${solvedCount.toLocaleString('en')}`}>×{solvedCount.toLocaleString('en')}</span>}</td>
    </tr>
  );
}

function Problems({ problems, facts }: { problems: ContestRow[]; facts: string }) {
  const ids = problems.map(({ id }) => id).join();
  const rows = useMemo(() => rowsOf(problems.map(({ id }) => id)), [ids]);
  const [before, setList] = useState<Selection>(() => startWith(rows));
  const list = useMemo(() => follow(before, rows), [before, rows]);
  const { current, selected } = list;
  const table = useRef<HTMLTableElement>(null);
  /** A single row is also selected by opening it. That is no reason to offer anything. */
  const [isMarked, setMarked] = useState(false);
  const isChoosing = selected.size > 1 || (isMarked && selected.size > 0);
  const check = (id: string, isRange = false) => {
    setList(select(list, id, isRange ? 'range' : isChoosing ? 'toggle' : 'one'));
    setMarked(true);
  };
  const clear = () => {
    setList({ ...list, selected: new Set() });
    table.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (current !== undefined) document.getElementById(`row-${current}`)?.scrollIntoView({ block: 'nearest' });
  }, [current]);
  /** The problems that an action on a row is about. */
  const pick = (id = current): PickedProblems | undefined => {
    return describe(new Set(id === undefined ? [] : targets(list, id)));
  };
  const describe = (about: ReadonlySet<string>): PickedProblems | undefined => {
    const picked = problems.filter(({ id }) => about.has(id));
    if (!picked.length) return undefined;
    return {
      problems: picked.map(({ id }) => id),
      several: picked.length > 1,
      startable: picked.some(({ started }) => !started),
      removable: picked.some(({ started }) => started),
      saved: picked.every(({ saved }) => saved),
      dismissable: false,
    };
  };
  const onKeyDown = (event: KeyboardEvent) => {
    // The star handles its own keys.
    if (event.target !== event.currentTarget) return;
    const next = type(list, event, 10);
    if (event.key === 'Escape') setMarked(false);
    const picked = event.key === 's' || isRemoval(event) ? pick() : undefined;
    if (next) setList(next);
    else if (event.key === ' ' && current !== undefined) check(current, event.shiftKey);
    else if (event.key === 'Enter' && current !== undefined) send({ type: 'open', id: current });
    else if (picked && !isRemoval(event)) send({ type: 'save', ids: picked.problems });
    else if (picked?.removable) send({ type: 'remove', ids: picked.problems });
    else return;
    event.preventDefault();
  };
  const chosen = isChoosing ? describe(selected) : undefined;
  return (
    <>
      <div class="line">
        {chosen ? <Actions chosen={chosen} onMenu={button => openMenu(table.current!, chosen, button)} onClear={clear} /> : <p class="facts">{facts}</p>}
      </div>
      <table
        class={`list${isChoosing ? ' choosing' : ''}`}
        ref={table}
        tabIndex={0}
        role="grid"
        aria-label="Problems"
        aria-multiselectable="true"
        aria-activedescendant={current && `row-${current}`}
        onKeyDown={onKeyDown}
        onFocus={e => e.target === e.currentTarget && current === undefined && setList(move(list, 1))}
        onContextMenu={e =>
          offerMenu(
            e,
            clicked => (clicked ? pick(clicked.closest('tr')?.dataset.id ?? '') : pick()),
            () => document.getElementById(`row-${current}`),
          )
        }
      >
        <tbody role="rowgroup">
          {problems.map(problem => (
            <Row
              key={problem.id}
              problem={problem}
              isSelected={selected.has(problem.id)}
              isChecked={isChoosing && selected.has(problem.id)}
              isCurrent={problem.id === current}
              onPress={e => {
                setList(press(list, problem.id, e));
                if (!e.button) setMarked(!isPlain(e));
              }}
              onCheck={e => check(problem.id, e.shiftKey)}
            />
          ))}
        </tbody>
      </table>
    </>
  );
}

/** What can be done with the problems that are selected. The rest is in the menu. */
const Actions = ({ chosen, onMenu, onClear }: { chosen: PickedProblems; onMenu: (button: Element) => void; onClear: () => void }) => {
  const { problems: ids, startable, saved } = chosen;
  return (
    <div class="actions" role="toolbar" aria-label="Selected problems">
      <span role="status">{ids.length} selected</span>
      {startable && (
        <Button primary onClick={() => send({ type: 'start', ids })}>
          Start solving
        </Button>
      )}
      <Button onClick={() => send({ type: 'browse', ids })}>Open on Codeforces</Button>
      <Star saved={saved} onClick={() => send({ type: 'save', ids })} />
      <IconButton icon="ellipsis" label="More actions" onClick={e => onMenu(e.currentTarget as Element)} />
      <IconButton icon="close" label="Clear selection" onClick={onClear} />
    </div>
  );
};

function Contest({ id, name, time, problems, complete, page }: ContestState) {
  const solved = problems.filter(({ status }) => status === 'solved').length;
  const facts = [time, complete && problems.length > 0 && `${solved} of ${problems.length} solved`].filter(Boolean);
  return (
    <>
      <header>
        <h1>{name}</h1>
        <Button onClick={() => send({ type: 'browse' })}>Open on Codeforces</Button>
      </header>
      {problems.length > 0 ? <Problems key={id} problems={problems} facts={facts.join(' · ')} /> : facts.length > 0 && <p class="facts">{facts.join(' · ')}</p>}
      {page?.phase === 'loading' && !problems.length && <p class="facts" role="status">Loading from Codeforces…</p>}
      {page?.phase === 'failed' && (
        <div class="failed">
          <p>{page.text}</p>
          <Button onClick={() => send({ type: 'reload' })}>Try again</Button>
        </div>
      )}
    </>
  );
}

window.addEventListener('message', event => {
  const state = event.data as ContestState;
  // VS Code hands this back when it restores the page after a restart.
  vscode.setState({ contestId: state.id });
  render(<Contest {...state} />, document.getElementById('root')!);
});
send({ type: 'ready' });
