import { render } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { ContestMessage, ContestRow, ContestState, PickedProblems } from '../src/messages';
import { isPlain, isRemoval, offerMenu, press, type } from './picking';
import { type Selection, follow, move, rowsOf, startWith, targets } from './selection';
import { Button, Icon, IconButton, Rating, vscode } from './shared';
import './contest.css';

const send = (message: ContestMessage) => vscode.postMessage(message);

function Row({ problem, isSelected, isCurrent, onPress }: { problem: ContestRow; isSelected: boolean; isCurrent: boolean; onPress: (event: MouseEvent) => void }) {
  const { id, index, rating, solvedCount, status, tries, started, saved } = problem;
  const wrong = tries > 0 && `${tries} wrong ${tries === 1 ? 'try' : 'tries'}`;
  const progress = status !== 'solved' && (wrong || (started && 'Started'));
  const label = status === 'solved' ? 'Solved' : status === 'tried' ? 'Tried' : started ? 'Started' : 'Not started';
  return (
    <tr id={`row-${id}`} data-id={id} class={`${isSelected ? 'selected' : ''}${isCurrent ? ' current' : ''}`} role="row" aria-selected={isSelected} onMouseDown={onPress} onClick={e => isPlain(e) && send({ type: 'open', id })}>
      <td class={`state ${status ?? ''}`} role="gridcell">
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
        <IconButton icon={saved ? 'star-full' : 'star-empty'} label={saved ? 'Remove from Saved' : 'Save'} pressed={saved} tabIndex={isCurrent ? 0 : -1} onClick={() => send({ type: 'save', ids: [id] })} />
      </td>
      <td class="number" role="gridcell">{rating ? <Rating value={rating} /> : solvedCount !== undefined && <span title={`Solved by ${solvedCount.toLocaleString('en')}`}>×{solvedCount.toLocaleString('en')}</span>}</td>
    </tr>
  );
}

function Problems({ problems }: { problems: ContestRow[] }) {
  const ids = problems.map(({ id }) => id).join();
  const rows = useMemo(() => rowsOf(problems.map(({ id }) => id)), [ids]);
  const [before, setList] = useState<Selection>(() => startWith(rows));
  const list = useMemo(() => follow(before, rows), [before, rows]);
  const { current } = list;
  useEffect(() => {
    if (current !== undefined) document.getElementById(`row-${current}`)?.scrollIntoView({ block: 'nearest' });
  }, [current]);
  /** The problems that an action on a row is about. */
  const pick = (id = current): PickedProblems | undefined => {
    const about = new Set(id === undefined ? [] : targets(list, id));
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
    const picked = event.key === 's' || isRemoval(event) ? pick() : undefined;
    if (next) setList(next);
    else if (event.key === 'Enter' && current !== undefined) send({ type: 'open', id: current });
    else if (picked && !isRemoval(event)) send({ type: 'save', ids: picked.problems });
    else if (picked?.removable) send({ type: 'remove', ids: picked.problems });
    else return;
    event.preventDefault();
  };
  return (
    <table
      class="list"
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
            isSelected={list.selected.has(problem.id)}
            isCurrent={problem.id === current}
            onPress={e => setList(press(list, problem.id, e))}
          />
        ))}
      </tbody>
    </table>
  );
}

function Contest({ id, name, time, problems, complete, page }: ContestState) {
  const solved = problems.filter(({ status }) => status === 'solved').length;
  const facts = [time, complete && problems.length > 0 && `${solved} of ${problems.length} solved`].filter(Boolean);
  return (
    <>
      <header>
        <h1>{name}</h1>
        <Button onClick={() => send({ type: 'browse' })}>Open on Codeforces</Button>
      </header>
      {facts.length > 0 && <p class="facts">{facts.join(' · ')}</p>}
      {problems.length > 0 && <Problems key={id} problems={problems} />}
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
