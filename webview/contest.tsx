import { render } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ContestMessage, ContestRow, ContestState, PickedProblems } from '../src/messages';
import { CheckBox, Count, ProblemTools, useChoosing } from './operations';
import { isPlain, isRemoval, offerMenu, openMenu, press, type } from './picking';
import { type Selection, follow, move, rowsOf, startWith, targets } from './selection';
import { Button, Fact, Icon, PageLink, Rating, Star, Title, vscode } from './shared';
import './contest.css';

const send = (message: ContestMessage) => vscode.postMessage(message);

interface RowProps {
  problem: ContestRow;
  isSelected: boolean;
  isChecked: boolean;
  isCurrent: boolean;
  onPress: (event: MouseEvent) => void;
  onCheck: (isRange: boolean) => void;
}

function Row({ problem, isSelected, isChecked, isCurrent, onPress, onCheck }: RowProps) {
  const { id, index, rating, solvedCount, status, tries, started, judging, saved } = problem;
  const wrong = tries > 0 && `${tries} wrong ${tries === 1 ? 'try' : 'tries'}`;
  const progress = judging || (status !== 'solved' && (wrong || (started && 'Started')));
  const label = status === 'solved' ? 'Solved' : status === 'tried' ? 'Tried' : started ? 'Started' : 'Not started';
  return (
    <tr id={`row-${id}`} data-id={id} class={`${isSelected ? 'selected' : ''}${isCurrent ? ' current' : ''}`} role="row" aria-selected={isSelected} onMouseDown={onPress} onClick={e => isPlain(e) && send({ type: 'open', id })}>
      <td class={`state ${status ?? ''}`} role="gridcell">
        {/* In the margin, so that it takes no room. */}
        <CheckBox name={index} checked={isChecked} onCheck={onCheck} />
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

function Problems({ problems }: { problems: ContestRow[] }) {
  const ids = problems.map(({ id }) => id).join();
  const rows = useMemo(() => rowsOf(problems.map(({ id }) => id)), [ids]);
  const [before, setList] = useState<Selection>(() => startWith(rows));
  const list = useMemo(() => follow(before, rows), [before, rows]);
  const { current, selected } = list;
  const table = useRef<HTMLTableElement>(null);
  const { isChoosing, check, setMarked } = useChoosing(list, setList);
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
      submittable: picked.filter(({ started, status }) => started && status !== 'solved').map(({ id }) => id),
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
  const picked = describe(isChoosing ? selected : new Set(rows.keys))!;
  return (
    <>
      <div class="line">
        {isChoosing && <Count count={selected.size} onClear={clear} />}
        <ProblemTools picked={picked} isAll={!isChoosing} send={send} onMenu={button => openMenu(table.current!, picked, button)} />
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
              onCheck={isRange => check(problem.id, isRange)}
            />
          ))}
        </tbody>
      </table>
    </>
  );
}

function Contest({ id, name, time, problems, complete, page }: ContestState) {
  const solved = problems.filter(({ status }) => status === 'solved').length;
  const submittable = problems.filter(({ started, status }) => started && status !== 'solved').map(({ id }) => id);
  return (
    <>
      <header>
        <div class="heading">
          <Title text={name}>
            <PageLink onClick={() => send({ type: 'browse-contest' })} />
          </Title>
          <dl class="details">
            {time && <Fact name={time.name}>{time.value}</Fact>}
            {complete && problems.length > 0 && (
              <Fact name="Solved">
                {solved} of {problems.length}
              </Fact>
            )}
          </dl>
        </div>
          <Button disabled={!submittable.length} title={submittable.length ? undefined : 'Nothing to submit'} onClick={() => send({ type: 'submit', ids: submittable })}>
            Submit All
          </Button>
      </header>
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
