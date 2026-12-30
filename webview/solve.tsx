import { render } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { markOutput, tokens } from '../src/checker';
import type { PageLoad, SolveMessage, SolveRequest, SolveState, StressPart } from '../src/messages';
import { type Exchange, type SubmissionState, type TestCase, type TestResult, problemHeading, sameInput, testNames } from '../src/model';
import { CheckBox, Count, Toolbar, useChoosing } from './operations';
import { useReorder } from './reorder';
import { type Selection, follow, move, rowsOf, select, selectAll, selectOne, startWith, targets } from './selection';
import { Accepted, Button, Icon, IconButton, inSeconds, isFailure, MenuButton, OUTCOMES, Rating, seconds, SUBMISSION_ICONS, vscode } from './shared';
import './solve.css';

const send = (message: SolveMessage) => vscode.postMessage(message);
const command = (name: string) => send({ type: 'command', command: `codeforces.${name}` });
const LONG_OUTPUT = 20_000;

function App({ state }: { state: SolveState }) {
  const { problem, run, menu } = state;
  // The view is hidden while no problem is open.
  if (!problem) return null;

  const busy = run.phase === 'compiling' || run.phase === 'running';

  return (
    <>
      {state.round.length > 1 && (
        <nav class="round" aria-label="Problems in this round">
          {state.round.map(({ id, index, status, tooltip }) => (
            <button
              class={status}
              aria-current={id === problem.id}
              aria-label={status ? `${index}, ${status}` : index}
              title={tooltip}
              onClick={() => id !== problem.id && send({ type: 'open', id })}
            >
              {index}
            </button>
          ))}
        </nav>
      )}
      <header class="head" data-vscode-context={JSON.stringify(menu)}>
        <div class="head-row">
          <h1>
            {problemHeading(problem)}
          </h1>
          {problem.rating && <Rating value={problem.rating} />}
        </div>
        <p class="meta">{problem.contestName ?? `Contest ${problem.contestId}`}</p>
        <div class="actions" role={menu?.done ? 'status' : undefined}>
          {!problem.source ? (
            <Button primary onClick={() => send({ type: 'start' })}>
              Start solving
            </Button>
          ) : menu?.done ? (
            <Accepted submission={state.submission} />
          ) : (
            <>
              <Button primary disabled={!busy && !problem.tests.length} onClick={() => command(busy ? 'stop' : 'run')}>
                {busy ? 'Stop' : 'Run tests'}
              </Button>
              <Button onClick={() => command('submit')}>Submit</Button>
            </>
          )}
          <MenuButton />
        </div>
      </header>
      {state.submission && !menu?.done && <Submission submission={state.submission} />}
      {state.submission && menu?.done && (state.submission.detail || state.submission.note) && (
        <p class="outcome-note">{[state.submission.detail, state.submission.note].filter(Boolean).map(text => <span key={text}>{text}</span>)}</p>
      )}
      {state.page && <Page page={state.page} />}
      {problem.interactive && !state.judged && (
        <div class="notice">
          <Icon name="info" />
          <p>
            Interactive problem. Without a judge, tests send all input at once, so a correct solution can fail.{' '}
            {problem.source && (
              <button class="link" onClick={() => command('createJudge')}>
                Create judge
              </button>
            )}
          </p>
        </div>
      )}
      {run.phase === 'compile-error' && (
        <section class="compiler error">
          <strong>Didn't compile</strong>
          <pre class="wrap" style={{ marginTop: '6px' }}>
            {run.output}
          </pre>
        </section>
      )}
      {run.phase === 'helper-error' && (
        <section class="compiler error">
          <strong>{run.title}</strong>
          {run.advice && <p class="advice">{run.advice}</p>}
          {run.output && (
            <pre class="wrap" style={{ marginTop: '6px' }}>
              {run.output.slice(0, LONG_OUTPUT)}
            </pre>
          )}
          {run.wantsChecker && (
            <p class="advice">
              If other answers are right as well,{' '}
              <button class="link" onClick={() => command('createChecker')}>
                create a checker
              </button>
              .
            </p>
          )}
          {run.input && <Block label="Input" text={run.input} />}
          {run.file && <Button onClick={() => send({ type: 'open-helper', role: run.file!.role })}>Open {run.file.name}</Button>}
        </section>
      )}
      {state.stress && <StressSetup parts={state.stress} />}
      {(problem.source || problem.tests.length > 0) && <Tests state={state} tests={problem.tests} />}
      {(run.phase === 'running' || run.phase === 'done') && run.warnings && (
        <details class="compiler">
          <summary>Compiler warnings</summary>
          <pre class="wrap" style={{ marginTop: '6px' }}>
            {run.warnings}
          </pre>
        </details>
      )}
    </>
  );
}

const LONG_COMMENT = 300;
const shorten = (text: string) => (text.length > LONG_COMMENT ? `${text.slice(0, LONG_COMMENT)}…` : text);

const Submission = ({ submission }: { submission: SubmissionState }) => (
  <div class={`notice ${submission.phase}`} role="status">
    <Icon name={SUBMISSION_ICONS[submission.phase]} spin={submission.phase === 'judging'} />
    <p>
      {submission.text}
      {submission.detail && ` ${submission.detail}`}
      {submission.failure?.comment && <span class="note">{shorten(submission.failure.comment)}</span>}
      {submission.note && <span class="note">{submission.note}</span>}
    </p>
  </div>
);

const Page = ({ page }: { page: PageLoad }) => (
  <div class="notice" role="status">
    {page.phase === 'loading' ? (
      <>
        <Icon name="loading" spin />
        <p>Loading from Codeforces</p>
      </>
    ) : (
      <>
        <Icon name="error" />
        <p>Couldn't load this problem</p>
      </>
    )}
  </div>
);

const STRESS_PARTS: Record<string, string> = {
  gen: 'Makes the random tests.',
  brute: 'Solves them slowly, but surely right.',
  judge: 'Talks to your solution and decides.',
};

/** What is still to do before a stress test can run. */
const StressSetup = ({ parts }: { parts: StressPart[] }) => (
  <section class="stress" aria-label="Stress test">
    <div class="stress-head">
      <strong>Stress test</strong>
      <IconButton icon="close" label="Close" onClick={() => send({ type: 'close-stress' })} />
    </div>
    <p>
      {parts.some(({ role }) => role === 'judge')
        ? 'Your solution gets random tests until it fails one with your judge.'
        : 'Your solution and a slow one get random tests until their answers differ.'}
    </p>
    <ul>
      {parts.map(({ role, file, state }) => (
        <li key={role} class={state}>
          <Icon name={state === 'ready' ? 'pass-filled' : 'circle-large-outline'} />
          <div>
            <button class="link" onClick={() => send({ type: 'open-helper', role })}>
              {file}
            </button>
            <p class="meta">
              {STRESS_PARTS[role]}{' '}
              {state !== 'ready' && <span class="todo">{role === 'brute' ? 'Not written yet.' : 'Still an example. Change it for this problem.'}</span>}
            </p>
          </div>
        </li>
      ))}
    </ul>
    {parts.every(({ state }) => state === 'ready') && <Button onClick={() => command('stressTest')}>Start stress test</Button>}
  </section>
);

/** The user asked for a new test, so the next one to appear gets the cursor. */
let adding = false;
/** What a menu or a key of VS Code asks the list to do. */
let onRequest: (request: SolveRequest) => void = () => {};

const rowOf = (id: string) => document.getElementById(`test-${id}`);

function Tests({ state, tests }: { state: SolveState; tests: TestCase[] }) {
  const { run } = state;
  const { source, id: problem } = state.problem!;
  const results = run.phase === 'running' || run.phase === 'done' ? run.results : {};
  const pending = ((run.phase === 'running' || run.phase === 'compiling') && run.pending) || [];
  const finished = tests.filter(test => results[test.id]);
  const passed = finished.filter(test => results[test.id].outcome === 'passed').length;
  const failed = finished.filter(test => isFailure(results[test.id])).length;
  const judged = passed + failed;
  const busy = run.phase === 'compiling' || run.phase === 'running';
  const stale = run.phase === 'done' && run.stale;
  const names = testNames(tests);
  const summary = () => {
    if (run.phase === 'compiling') return 'Compiling…';
    if ('stress' in run && run.stress) {
      const { passed, found, changed } = run.stress;
      const count = `${passed.toLocaleString('en')} random test${passed === 1 ? '' : 's'} passed`;
      if (found && results[found.test]) return stale ? 'Changed since the stress test' : `Random test ${found.seed} failed: ${names.get(found.test)}`;
      if (!found && changed) return `${count}, then ${changed} changed`;
      if (!found) return run.phase === 'running' ? `${count}, looking for one that fails…` : passed ? count : 'Stopped';
    }
    if (run.phase === 'running') return 'Running…';
    if (stale) return 'Changed since the last run';
    if (finished.some(test => results[test.id].outcome === 'stopped')) return 'Stopped';
    const broken = finished.find(test => ['checker-failed', 'judge-failed'].includes(results[test.id].outcome));
    if (broken) return OUTCOMES[results[broken.id].outcome];
    if (judged === 1 && tests.length === 1) return passed ? 'Passed' : 'Failed';
    if (judged) return passed === tests.length ? `All ${passed} passed` : `${passed} of ${judged} passed${finished.length < tests.length ? `, ${tests.length - finished.length} not run` : ''}`;
    if (finished.length) return 'Finished';
    return tests.length === 1 ? '1 test' : `${tests.length} tests`;
  };
  const tone = run.phase !== 'done' || stale ? '' : failed ? 'some-failed' : passed === tests.length && passed > 0 ? 'all-passed' : '';

  const ids = tests.map(({ id }) => id);
  const rows = useMemo(() => rowsOf(ids), [ids.join()]);
  const [kept, setList] = useState(() => startWith(rows));
  const list = follow(kept, rows);
  /** Whether the keyboard is on a row, and not in a text of it. */
  const [active, setActive] = useState(false);
  const [renaming, setRenaming] = useState<string>();
  const { isChoosing, check, setMarked } = useChoosing(list, setList);
  const change = (next: Selection, marks = false) => {
    setList(next);
    if (marks || next.selected !== list.selected) setMarked(marks);
    if (next.current !== undefined) rowOf(next.current)?.focus();
  };
  onRequest = request => {
    if (request.type === 'select-tests') change(selectAll(list));
    else if (rowOf(request.id)) setRenaming(request.id);
  };

  /** Whether the keyboard was on a row until now. */
  const wasActive = useRef(false);
  useEffect(() => {
    if (list === kept) return;
    setList(list);
    // The row with the keyboard was deleted.
    if (wasActive.current && document.activeElement === document.body && list.current !== undefined) rowOf(list.current)?.focus();
  }, [rows]);
  // A menu of VS Code takes the keyboard away, and gives it back to the page but not to the row.
  useEffect(() => {
    const goBack = () => wasActive.current && document.activeElement === document.body && !renaming && list.current !== undefined && rowOf(list.current)?.focus();
    window.addEventListener('focus', goBack);
    return () => window.removeEventListener('focus', goBack);
  }, [list, renaming]);
  const about = active && list.current !== undefined ? targets(list, list.current) : [];
  // Before the next key, which may be the one that deletes them.
  useLayoutEffect(() => send({ type: 'focus-tests', ids: about }), [about.join()]);

  const onFocus = (target: Element) => {
    const row = target instanceof HTMLInputElement ? null : target.closest<HTMLElement>('.test-title');
    setActive(row !== null);
    wasActive.current = row !== null;
    const id = row?.dataset.test;
    // A key may have changed more than that just now.
    if (id !== undefined) setList(now => (now.current === id ? now : { ...follow(now, rows), current: id }));
  };

  const chosen = ids.filter(id => list.selected.has(id));
  const own = tests.filter(test => !test.sample && list.selected.has(test.id)).map(({ id }) => id);
  const only = chosen.length === 1 ? chosen[0] : undefined;
  const movable = tests.filter(test => !test.sample).map(({ id }) => id);
  const { drag, start } = useReorder(
    movable,
    id => rowOf(id)?.parentElement ?? null,
    ({ ids, before }) => send({ type: 'move-tests', problem, ids, before }),
  );
  const dropAt = (id: string) => (drag?.before === id ? ' drop-before' : drag && !drag.before && id === movable[movable.length - 1] ? ' drop-after' : '');
  const them = only ? names.get(only) : `${chosen.length} tests`;
  return (
    <section class={stale ? 'stale' : ''}>
      <div class="tests-head">
        {isChoosing ? (
          <Count count={chosen.length} onClear={() => change({ ...list, selected: new Set() })} />
        ) : (
          <span class={tone} role="status">
            {summary()}
          </span>
        )}
        <Toolbar label={isChoosing ? 'Selected tests' : 'Tests'}>
          {source && busy && <IconButton icon="debug-stop" label="Stop" onClick={() => command('stop')} />}
          {isChoosing ? (
            <>
              {source && !busy && <IconButton icon="play" label={`Run ${them}`} onClick={() => send({ type: 'run-tests', ids: chosen })} />}
              {source && state.debug && only && <IconButton icon="debug-alt" label={`Debug ${them}`} onClick={() => send({ type: 'debug-test', id: only })} />}
              {only && <IconButton icon="edit" label={`Rename ${them}`} disabled={!own.length} onClick={() => setRenaming(only)} />}
              <IconButton icon="trash" label={own.length ? `Delete ${own.length === chosen.length ? them : `${own.length} of ${them}`}` : "Samples can't be deleted"} disabled={!own.length} onClick={() => send({ type: 'delete-tests', ids: own })} />
            </>
          ) : (
            <>
              {source && !busy && <IconButton icon="run-all" label="Run tests" disabled={!tests.length} onClick={() => command('run')} />}
              {source && <IconButton icon="beaker" label="Stress test" disabled={busy} onClick={() => command('stressTest')} />}
              <IconButton
                icon="add"
                label="Add test"
                onClick={() => {
                  adding = true;
                  send({ type: 'add-test' });
                }}
              />
            </>
          )}
        </Toolbar>
      </div>
      <div class={`tests${active ? ' active' : ''}${isChoosing ? ' choosing' : ''}${drag ? ' dragging' : ''}`} role="treegrid" aria-label="Tests" aria-multiselectable onFocusIn={e => onFocus(e.target as Element)} onFocusOut={() => setActive(false)}>
        {tests.map((test, i) => (
          <Test
            key={test.id}
            problem={problem}
            test={test}
            name={names.get(test.id)!}
            result={results[test.id]}
            pending={pending.includes(test.id)}
            found={run.phase === 'done' && run.stress?.found?.test === test.id}
            isRejected={state.submission?.failure?.input !== undefined && sameInput(state.submission.failure.input, test.input)}
            canRun={Boolean(source)}
            canDebug={Boolean(source && state.debug)}
            tests={tests}
            list={list}
            isTabStop={list.current === undefined ? i === 0 : list.current === test.id}
            onChange={change}
            isChecked={isChoosing && list.selected.has(test.id)}
            onCheck={isRange => check(test.id, isRange)}
            marks={`${drag?.ids.includes(test.id) ? ' moving' : ''}${dropAt(test.id)}`}
            onGrab={e => start(e, targets(list, test.id).filter(id => movable.includes(id)))}
            isRenaming={renaming === test.id}
            onRenamed={name => {
              setRenaming(undefined);
              if (name !== undefined) send({ type: 'rename-test', problem, id: test.id, name });
            }}
          />
        ))}
      </div>
    </section>
  );
}

interface TestProps {
  problem: string;
  test: TestCase;
  name: string;
  result?: TestResult;
  pending: boolean;
  /** A stress test has just ended with it. */
  found: boolean;
  /** Codeforces turned the last submission down because of it. */
  isRejected: boolean;
  canRun: boolean;
  canDebug: boolean;
  tests: TestCase[];
  list: Selection;
  /** The one row that Tab goes to. */
  isTabStop: boolean;
  /** `marks` says that the user is picking rows, and not just going to one. */
  onChange: (list: Selection, marks?: boolean) => void;
  isChecked: boolean;
  onCheck: (isRange: boolean) => void;
  /** How it looks while tests are dragged. */
  marks: string;
  onGrab: (e: PointerEvent) => void;
  isRenaming: boolean;
  /** Without a name, the old one stays. */
  onRenamed: (name?: string) => void;
}

const took = ({ outcome, ms, limitMs = 0 }: TestResult) =>
  outcome === 'stopped' ? undefined : `Ran for ${seconds(ms)}${outcome === 'timeout' ? `, the limit is ${inSeconds(limitMs)}` : ''}`;

/** What makes one result differ from the next. Every update brings new copies of the same ones. */
const signature = (result?: TestResult) => result && JSON.stringify([result.outcome, result.ms, result.stdout.length, result.exit]);

const isMac = navigator.platform.startsWith('Mac');

function Test({ problem, test, name, result, pending, found, isRejected, canRun, canDebug, tests, list, isTabStop, onChange, isChecked, onCheck, marks, onGrab, isRenaming, onRenamed }: TestProps) {
  const { id } = test;
  const failed = isFailure(result);
  const latest = signature(result);
  const remembered = folds()[id];
  // Open what needs attention, but never fold away something the user is reading,
  // and never open again what they folded.
  const [open, setOpenNow] = useState(remembered && remembered.result === latest ? remembered.open : failed || isRejected || (!test.sample && !test.input));
  const lastResult = useRef(latest);
  const setOpen = (next: boolean) => {
    vscode.setState({ ...vscode.getState(), folds: { ...folds(), [id]: { open: next, result: latest } } });
    setOpenNow(next);
  };
  useEffect(() => {
    if (latest !== lastResult.current && failed) setOpen(true);
    lastResult.current = latest;
  }, [latest]);
  const element = useRef<HTMLDivElement>(null);
  const write = () => element.current!.querySelector('textarea')?.focus();
  useEffect(() => {
    if (!adding || test.sample || test.input) return;
    adding = false;
    element.current!.scrollIntoView({ block: 'nearest' });
    write();
  }, []);

  useEffect(() => {
    if (found) element.current!.scrollIntoView({ block: 'nearest' });
  }, [found]);
  const wasRejected = useRef(isRejected);
  useEffect(() => {
    if (isRejected && !wasRejected.current) setOpen(true);
    wasRejected.current = isRejected;
  }, [isRejected]);

  // As in VS Code's own trees, a plain click selects and folds, and one with a key only selects.
  const click = (e: MouseEvent) => {
    const how = e.shiftKey ? 'range' : (isMac ? e.metaKey : e.ctrlKey) ? 'toggle' : 'one';
    onChange(select(list, id, how), how !== 'one');
    if (how === 'one') setOpen(!open);
  };
  const press = (e: KeyboardEvent) => {
    // The buttons of the row have keys of their own.
    if (e.target !== e.currentTarget) return;
    // VS Code tells the list to select everything. The page itself would mark all of its text.
    if (e.key === 'a' && (e.ctrlKey || e.metaKey)) return e.preventDefault();
    // These move the test, which VS Code sees to.
    if (e.altKey) return;
    const isToggle = e.shiftKey && (e.ctrlKey || e.metaKey);
    const actions: Record<string, () => void> = {
      ArrowDown: () => onChange(move(list, 1, e.shiftKey)),
      ArrowUp: () => onChange(move(list, -1, e.shiftKey)),
      Home: () => onChange(move(list, -Infinity, e.shiftKey)),
      End: () => onChange(move(list, Infinity, e.shiftKey)),
      ArrowRight: () => (open ? write() : setOpen(true)),
      ArrowLeft: () => setOpen(false),
      ' ': () => setOpen(!open),
      Escape: () => onChange(selectOne(list)),
      Enter: () => {
        onChange(select(list, id, isToggle ? 'toggle' : 'one'), isToggle);
        if (!isToggle) setOpen(!open);
      },
    };
    if (!actions[e.key]) return;
    e.preventDefault();
    actions[e.key]();
  };

  const about = targets(list, id);
  const several = about.length > 1;
  const own = tests.filter(test => !test.sample).map(({ id }) => id);
  const isAbout = about.some(id => own.includes(id));
  const context = {
    webviewSection: 'test',
    preventDefaultContextMenuItems: true,
    tests: about,
    several,
    canDebug: canDebug && !several,
    canRename: !test.sample && !several,
    canMoveUp: isAbout && !about.includes(own[0]),
    canMoveDown: isAbout && !about.includes(own[own.length - 1]),
    canDelete: isAbout,
  };
  const icon = pending ? 'loading' : !result ? 'circle-large-outline' : failed ? 'error' : result.outcome === 'passed' ? 'pass-filled' : 'circle-large-filled';
  const outcome = pending ? 'running' : result && (result.outcome === 'passed' ? `passed in ${seconds(result.ms)}` : OUTCOMES[result.outcome]);
  return (
    <div ref={element} role="rowgroup" class={`test ${failed ? 'failed' : result?.outcome === 'passed' ? 'passed' : ''}${marks}`}>
      <div
        id={`test-${id}`}
        class="test-title"
        role="row"
        tabIndex={isTabStop ? 0 : -1}
        aria-level={1}
        aria-expanded={open}
        aria-selected={list.selected.has(id)}
        aria-label={[name, outcome].filter(Boolean).join(', ')}
        aria-keyshortcuts={test.sample ? undefined : 'F2 Alt+ArrowUp Alt+ArrowDown Delete'}
        data-test={id}
        data-vscode-context={isRenaming ? undefined : JSON.stringify(context)}
        onPointerDown={test.sample ? undefined : onGrab}
        onClick={click}
        onKeyDown={press}
      >
        <div class="test-label" role="gridcell">
          <Icon name={open ? 'chevron-down' : 'chevron-right'} />
          {/* The box takes the place of the state. */}
          <span class="state">
            <Icon name={icon} spin={pending} />
            <CheckBox name={name} checked={isChecked} onCheck={onCheck} />
          </span>
          {isRenaming ? (
            <NameInput
              name={name}
              usual={testNames(tests, false).get(id)!}
              onDone={(name, goBack) => {
                onRenamed(name);
                if (goBack) rowOf(id)?.focus();
              }}
            />
          ) : (
            <span class="test-name" title={name}>
              {name}
            </span>
          )}
          {result && !isRenaming && (
            <span class="outcome" title={took(result)}>
              {result.outcome === 'passed' ? seconds(result.ms) : OUTCOMES[result.outcome]}
            </span>
          )}
        </div>
        {canRun && !isRenaming && (
          <div class="test-tools" role="gridcell" onClick={e => e.stopPropagation()}>
            <IconButton icon="play" label={several ? `Run ${about.length} selected tests` : `Run ${name}`} onClick={() => send({ type: 'run-tests', ids: about })} />
            {canDebug && <IconButton icon="debug-alt" label={`Debug ${name}`} onClick={() => send({ type: 'debug-test', id })} />}
          </div>
        )}
      </div>
      {open && (
        <div role="row" aria-level={2}>
          <div role="gridcell" onKeyDown={e => e.key === 'Escape' && rowOf(id)?.focus()}>
            <TestBody problem={problem} test={test} result={result} />
          </div>
        </div>
      )}
    </div>
  );
}

function NameInput({ name, usual, onDone }: { name: string; usual: string; onDone: (name: string | undefined, goBack: boolean) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const isDone = useRef(false);
  const done = (save: boolean, goBack: boolean) => {
    if (isDone.current) return;
    isDone.current = true;
    onDone(save ? input.current!.value : undefined, goBack);
  };
  useEffect(() => input.current!.select(), []);
  return (
    <input
      ref={input}
      class="name-input"
      aria-label="Name of the test. Press Enter to save or Escape to cancel."
      defaultValue={name}
      placeholder={usual}
      maxLength={100}
      spellcheck={false}
      onClick={e => e.stopPropagation()}
      onBlur={() => done(true, false)}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === 'Enter' || e.key === 'Escape') done(e.key === 'Enter', true);
      }}
    />
  );
}

function TestBody({ problem, test, result }: { problem: string; test: TestCase; result?: TestResult }) {
  const [input, setInput] = useState(test.input);
  const [expected, setExpected] = useState(test.expected);
  const unsaved = useRef<{ input: string; expected: string } | undefined>(undefined);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!unsaved.current) {
      setInput(test.input);
      setExpected(test.expected);
    }
  }, [test.input, test.expected]);

  const flush = () => {
    window.clearTimeout(timer.current);
    if (unsaved.current) send({ type: 'edit-test', problem, id: test.id, ...unsaved.current });
    unsaved.current = undefined;
  };
  useEffect(() => flush, []);
  const edit = (next: { input: string; expected: string }) => {
    setInput(next.input);
    setExpected(next.expected);
    unsaved.current = next;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, 400);
  };

  return (
    // A shortcut such as Run is about to use this text, so it can't wait for the pause.
    <div class="test-body" onKeyDown={e => (e.ctrlKey || e.metaKey) && flush()}>
      <div class="field">
        <div class="field-label">
          <span>Input</span>
        </div>
        <textarea aria-label="Input" spellcheck={false} value={input} onBlur={flush} onInput={e => edit({ input: e.currentTarget.value, expected })} />
      </div>
      <div class="field">
        <div class="field-label">
          <span>Expected output</span>
        </div>
        <textarea aria-label="Expected output" spellcheck={false} value={expected} onBlur={flush} onInput={e => edit({ input, expected: e.currentTarget.value })} />
      </div>
      {result && <Output test={test} result={result} />}
    </div>
  );
}

function Output({ test, result }: { test: TestCase; result: TestResult }) {
  const clipped = result.stdout.length > LONG_OUTPUT;
  const text = clipped ? result.stdout.slice(0, LONG_OUTPUT) : result.stdout;
  const talked = Boolean(result.transcript?.length);
  return (
    <>
      {(result.note || result.message) && <Block label={result.by === 'judge' ? 'Judge' : 'Checker'} note={result.note} text={result.message} />}
      {talked && <Transcript entries={result.transcript!} exit={result.exit} />}
      {!talked && <div class="field">
        <div class="field-label">
          <span>Your output{result.exit ? ` (${result.exit})` : ''}</span>
          {result.outcome === 'wrong' && !result.by && (
            <>
              <IconButton icon="check" label="Accept this output as the expected one" onClick={() => send({ type: 'accept-output', id: test.id })} />
              <IconButton icon="diff" label="Compare side by side" onClick={() => send({ type: 'diff', id: test.id })} />
            </>
          )}
        </div>
        <pre>
          {!text.trim()
            ? '(empty stdout)'
            : result.outcome === 'wrong' && !result.by
              ? markOutput(test.expected, text, result.real).map((line, i) => (
                  <>
                    {i > 0 && '\n'}
                    {line.map(piece => (piece.wrong ? <mark>{piece.text}</mark> : piece.text))}
                  </>
                ))
              : text.trimEnd()}
          {clipped && '\n…'}
        </pre>
        {result.outcome === 'wrong' && !result.by && !clipped && <Missing count={tokens(test.expected).length - tokens(text).length} />}
      </div>}
      {result.stderr.trim() && (
        <div class="field">
          <div class="field-label">
            <span>Error stream</span>
          </div>
          <pre class="wrap">{result.stderr.slice(0, LONG_OUTPUT).trimEnd()}</pre>
        </div>
      )}
    </>
  );
}

const Block = ({ label, note, text }: { label: string; note?: string; text?: string }) => (
  <div class="field">
    <div class="field-label">
      <span>{label}</span>
    </div>
    {note && <p class="note">{note}</p>}
    {text && <pre class="wrap">{text.slice(0, LONG_OUTPUT).trimEnd()}</pre>}
  </div>
);

/** Who said what in an interactive test. */
function Transcript({ entries, exit }: { entries: Exchange[]; exit?: string }) {
  const lines = entries.flatMap(({ from, text }) =>
    text
      .replace(/\n$/, '')
      .split('\n')
      .map((line, i) => ({ line, speaker: i ? '' : from === 'judge' ? 'Judge' : 'You' })),
  );
  return (
    <div class="field">
      <div class="field-label">
        <span>Exchange{exit ? ` (${exit})` : ''}</span>
      </div>
      <pre class="transcript">
        {lines.slice(0, 2000).map(({ line, speaker }) => (
          <div>
            <span>{speaker}</span>
            {line}
          </div>
        ))}
        {lines.length > 2000 && '…'}
      </pre>
    </div>
  );
}

const Missing = ({ count }: { count: number }) =>
  count > 0 ? <p class="meta">{count === 1 ? '1 value is missing' : `${count} values are missing`}</p> : null;

const folds = (): Record<string, { open: boolean; result?: string }> => vscode.getState()?.folds ?? {};

const root = document.getElementById('root')!;
window.addEventListener('message', event => {
  if ('type' in event.data) return onRequest(event.data as SolveRequest);
  const state = event.data as SolveState;
  render(<App key={state.problem?.id} state={state} />, root);
});
send({ type: 'ready' });
