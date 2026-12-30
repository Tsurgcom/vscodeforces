import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { markOutput, tokens } from '../src/checker';
import type { PageLoad, SolveMessage, SolveState } from '../src/messages';
import { type Exchange, type SubmissionState, type TestCase, type TestResult, testNames } from '../src/model';
import { Button, Icon, IconButton, OUTCOMES, Rating, isFailure, seconds, vscode } from './shared';
import './solve.css';

const send = (message: SolveMessage) => vscode.postMessage(message);
const command = (name: string) => send({ type: 'command', command: `codeforces.${name}` });
const LONG_OUTPUT = 20_000;

function App({ state }: { state: SolveState }) {
  const { problem, run } = state;
  // The view is hidden while no problem is open.
  if (!problem) return null;

  const busy = run.phase === 'compiling' || run.phase === 'running';
  const facts = [
    problem.timeLimitMs && seconds(problem.timeLimitMs),
    problem.memoryLimitMb && `${problem.memoryLimitMb} MB`,
    problem.contestName,
  ].filter(Boolean);

  return (
    <>
      <header class="head">
        <div class="head-row">
          <h1>
            {problem.index}. {problem.name}
          </h1>
          {problem.rating && <Rating value={problem.rating} />}
        </div>
        <p class="meta">{facts.length ? facts.join(' · ') : problem.id}</p>
        <div class="actions">
          {!problem.source ? (
            <Button primary onClick={() => send({ type: 'start' })}>
              Start solving
            </Button>
          ) : busy ? (
            <Button primary onClick={() => command('stop')}>
              Stop
            </Button>
          ) : (
            <Button primary disabled={!problem.tests.length} onClick={() => command('run')}>
              Run tests
            </Button>
          )}
          {problem.source && (
            <Button onClick={() => command('submit')}>
              Submit
            </Button>
          )}
        </div>
      </header>
      {state.round.length > 1 && (
        <nav class="round" aria-label="Problems in this round">
          {state.round.map(({ id, index, status, tooltip }) => (
            <button
              class={status}
              aria-current={id === problem.id}
              title={tooltip}
              onClick={() => id !== problem.id && send({ type: 'open', id })}
            >
              {index}
            </button>
          ))}
        </nav>
      )}
      {state.submission && <Submission submission={state.submission} />}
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
          {run.output && (
            <pre class="wrap" style={{ marginTop: '6px' }}>
              {run.output.slice(0, LONG_OUTPUT)}
            </pre>
          )}
          {run.input && <Block label="Input" text={run.input} />}
        </section>
      )}
      {(problem.source || problem.tests.length > 0) && <Tests state={state} tests={problem.tests} />}
      {(run.phase === 'running' || run.phase === 'done') && run.warnings && (
        <details class="compiler">
          <summary>Compiler warnings</summary>
          <pre class="wrap" style={{ marginTop: '6px' }}>
            {run.warnings}
          </pre>
        </details>
      )}
      {problem.source && <Notes id={problem.id} text={problem.notes ?? ''} file={problem.source.replace(/\.[^./]*$/, '.md')} />}
    </>
  );
}

/** The same text as the Markdown file beside the solution. */
function Notes({ id, text, file }: { id: string; text: string; file: string }) {
  const [draft, setDraft] = useState(text);
  const timer = useRef<number | undefined>(undefined);
  const unsaved = useRef<string | undefined>(undefined);
  const flush = () => {
    window.clearTimeout(timer.current);
    if (unsaved.current !== undefined) send({ type: 'notes', id, text: unsaved.current });
    unsaved.current = undefined;
  };
  useEffect(() => flush, []);
  // The file may be edited too. What is being typed here wins, until it has been saved.
  useEffect(() => {
    if (unsaved.current === undefined) setDraft(text);
  }, [text]);
  return (
    <section class="notes">
      <div class="field-label">
        <label for="notes">Notes</label>
        <IconButton
          icon="go-to-file"
          label={`Open ${file}`}
          onClick={() => {
            flush();
            send({ type: 'open-notes' });
          }}
        />
      </div>
      <textarea
        id="notes"
        value={draft}
        onBlur={flush}
        onKeyDown={e => (e.ctrlKey || e.metaKey) && flush()}
        onInput={e => {
          setDraft((unsaved.current = e.currentTarget.value));
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(flush, 500);
        }}
      />
    </section>
  );
}

const SUBMISSION_ICONS: Record<SubmissionState['phase'], string> = {
  waiting: 'browser',
  judging: 'loading',
  accepted: 'pass-filled',
  rejected: 'error',
  'gave-up': 'question',
};

const Submission = ({ submission }: { submission: SubmissionState }) => (
  <div class={`notice ${submission.phase}`} role="status">
    <Icon name={SUBMISSION_ICONS[submission.phase]} spin={submission.phase === 'judging'} />
    <p>
      {submission.text}
      {submission.detail && <span class="detail"> · {submission.detail}</span>}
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

/** The user asked for a new test, so the next one to appear gets the cursor. */
let adding = false;

function Tests({ state, tests }: { state: SolveState; tests: TestCase[] }) {
  const { run } = state;
  const results = run.phase === 'running' || run.phase === 'done' ? run.results : {};
  const finished = tests.filter(test => results[test.id]);
  const passed = finished.filter(test => results[test.id].outcome === 'passed').length;
  const failed = finished.filter(test => isFailure(results[test.id])).length;
  const judged = passed + failed;
  const summary = () => {
    if (run.phase === 'compiling') return 'Compiling…';
    if ('stress' in run && run.stress) {
      const { passed, found } = run.stress;
      if (found && results[found.test]) return `Random test ${found.seed} failed`;
      if (!found) return `${passed.toLocaleString('en')} random test${passed === 1 ? '' : 's'} passed${run.phase === 'running' ? '…' : ''}`;
    }
    if (run.phase === 'running') return `Running ${tests.length - run.pending.length + (run.pending.length ? 1 : 0)} of ${tests.length}…`;
    if (finished.some(test => results[test.id].outcome === 'stopped')) return 'Stopped';
    const broken = finished.find(test => ['checker-failed', 'judge-failed'].includes(results[test.id].outcome));
    if (broken) return OUTCOMES[results[broken.id].outcome];
    if (judged === 1 && tests.length === 1) return passed ? 'Passed' : 'Failed';
    if (judged) return passed === tests.length ? `All ${passed} passed` : `${passed} of ${judged} passed${judged < tests.length ? `, ${tests.length - judged} not run` : ''}`;
    if (finished.length) return 'Finished';
    return tests.length === 1 ? '1 test' : `${tests.length} tests`;
  };
  const tone = run.phase !== 'done' ? '' : failed ? 'some-failed' : passed === tests.length && passed > 0 ? 'all-passed' : '';
  const names = testNames(tests);

  return (
    <section>
      <div class="tests-head">
        <span class={tone} role="status">
          {summary()}
        </span>
        <IconButton
          icon="add"
          label="Add test"
          onClick={() => {
            adding = true;
            send({ type: 'add-test' });
          }}
        />
      </div>
      {tests.map(test => (
        <Test
          key={test.id}
          problem={state.problem!.id}
          test={test}
          name={names.get(test.id)!}
          result={results[test.id]}
          pending={run.phase === 'running' && run.pending.includes(test.id)}
          limit={state.problem?.timeLimitMs}
          found={run.phase === 'done' && run.stress?.found?.test === test.id}
          debug={state.debug}
        />
      ))}
    </section>
  );
}

interface TestProps {
  problem: string;
  test: TestCase;
  name: string;
  result?: TestResult;
  pending: boolean;
  limit?: number;
  /** A stress test has just ended with it. */
  found: boolean;
  debug?: boolean;
}

/** What makes one result differ from the next. Every update brings new copies of the same ones. */
const signature = (result?: TestResult) => result && JSON.stringify([result.outcome, result.ms, result.stdout.length, result.exit]);

function Test({ problem, test, name, result, pending, limit, found, debug }: TestProps) {
  const failed = isFailure(result);
  const latest = signature(result);
  const remembered = folds()[test.id];
  // Open what needs attention, but never fold away something the user is reading,
  // and never open again what they folded.
  const [open, setOpenNow] = useState(remembered && remembered.result === latest ? remembered.open : failed || (!test.sample && !test.input));
  const lastResult = useRef(latest);
  const setOpen = (next: boolean) => {
    vscode.setState({ ...vscode.getState(), folds: { ...folds(), [test.id]: { open: next, result: latest } } });
    setOpenNow(next);
  };
  useEffect(() => {
    if (latest !== lastResult.current && failed) setOpen(true);
    lastResult.current = latest;
  }, [latest]);
  const element = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!adding || test.sample || test.input) return;
    adding = false;
    element.current!.scrollIntoView({ block: 'nearest' });
    element.current!.querySelector('textarea')?.focus();
  }, []);

  useEffect(() => {
    if (found) element.current!.scrollIntoView({ block: 'nearest' });
  }, [found]);

  const icon = pending ? 'loading' : !result ? 'circle-large-outline' : failed ? 'error' : result.outcome === 'passed' ? 'pass-filled' : 'circle-large-filled';
  return (
    <article ref={element} class={`test ${failed ? 'failed' : result?.outcome === 'passed' ? 'passed' : ''}`}>
      <div class="test-title">
        <button class="test-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name={open ? 'chevron-down' : 'chevron-right'} />
          <Icon name={icon} spin={pending} />
          <span class="test-name">{name}</span>
          {result && result.outcome !== 'passed' && <span class="outcome">{OUTCOMES[result.outcome]}</span>}
          {result && result.outcome !== 'stopped' && (
            <span class="time">
              {result.outcome === 'timeout' ? `>${seconds(limit ?? 2000)}` : seconds(result.ms)}
            </span>
          )}
        </button>
        <div class="test-tools">
          <IconButton icon="play" label={`Run ${name}`} onClick={() => send({ type: 'run-test', id: test.id })} />
          {debug && <IconButton icon="debug-alt" label={`Debug ${name}`} onClick={() => send({ type: 'debug-test', id: test.id })} />}
          <IconButton icon="trash" label={`Delete ${name}`} onClick={() => send({ type: 'delete-test', id: test.id })} />
        </div>
      </div>
      {open && <TestBody problem={problem} test={test} result={result} />}
    </article>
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
            ? '(nothing printed)'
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
  const state = event.data as SolveState;
  render(<App key={state.problem?.id} state={state} />, root);
});
send({ type: 'ready' });
