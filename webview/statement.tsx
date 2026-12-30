import { type ComponentChildren, render } from 'preact';
import { markOutput } from '../src/checker';
import type { PageLoad, StatementMessage, StatementState } from '../src/messages';
import { type Failure, type RunState, type SubmissionState, type TestResult, problemHeading, sameInput, testNames } from '../src/model';
import { isShortened } from '../src/protocol';
import { type Article, type Sample, buildArticle, copyButton, element, limitElement } from './article';
import { Notes } from './notes';
import { hide } from './popover';
import { Button, Fact, Icon, IconButton, MenuButton, OUTCOMES, PageLink, Rating, SUBMISSION_ICONS, Star, Title, inSeconds, isFailure, vscode } from './shared';
import './statement.css';

const send = (message: StatementMessage) => vscode.postMessage(message);
const command = (name: string) => send({ type: 'command', command: `codeforces.${name}` });
const copy = (text: string) => send({ type: 'copy', text });

const root = document.getElementById('root')!;
const bar = element('header', 'bar');
const page = element('article', 'page');
root.append(bar, page);

let state: StatementState | undefined;
let article: Article | undefined;
/** Where the reader was in each problem. */
const positions = new Map<string, number>();

function Bar({ state }: { state: StatementState }) {
  const { problem, previous, next } = state;
  return (
    <>
      {(previous || next) && (
        <nav aria-label="Round">
          <IconButton icon="chevron-left" label={previous?.name ?? 'No previous problem'} disabled={!previous} onClick={() => previous && send({ type: 'open', id: previous.id })} />
          <IconButton icon="chevron-right" label={next?.name ?? 'No next problem'} disabled={!next} onClick={() => next && send({ type: 'open', id: next.id })} />
        </nav>
      )}
      <span class="bar-title" aria-hidden="true">
        {problemHeading(problem)}
      </span>
      {state.submission && <Verdict submission={state.submission} />}
    </>
  );
}

/** How the last submission is going, or went. */
const Verdict = ({ submission: { phase, text, detail } }: { submission: SubmissionState }) => (
  <span class={`submission ${phase}`} title={detail}>
    <Icon name={SUBMISSION_ICONS[phase]} spin={phase === 'judging'} />
    {text}
  </span>
);

const LONG = 20_000;

function Pane({ label, text, wide, children }: { label: string; text: string; wide?: boolean; children?: ComponentChildren }) {
  return (
    <div class={`pane ${wide ? 'wide' : ''}`}>
      <div class="pane-label">
        {label}
        <IconButton icon="copy" label={`Copy ${label.toLowerCase()}`} onClick={() => copy(text)} />
      </div>
      <pre>{children ?? text.replace(/\r/g, '').trimEnd().slice(0, LONG)}</pre>
    </div>
  );
}

/** The test that a submission failed, as far as Codeforces shows it. */
function Failed({ number, input, expected, output, comment }: Failure) {
  const isWhole = expected !== undefined && output !== undefined && !isShortened(expected) && !isShortened(output);
  return (
    <div class="sample failure">
      <div class="sample-head">
        <span class="sample-name">{number ? `Codeforces test ${number}` : 'Compiler'}</span>
        <span class="verdict" />
        <IconButton icon="close" label="Hide" onClick={() => send({ type: 'hide-failure' })} />
      </div>
      {input?.trim() && <Pane label="Input" text={input} />}
      {expected?.trim() && <Pane label="Expected output" text={expected} />}
      {output !== undefined && number && (
        <Pane label="Your output" text={output} wide={!input?.trim() || !expected?.trim()}>
          {!output.trim()
            ? '(empty stdout)'
            : !isWhole
              ? undefined
              : markOutput(expected, output).map((line, i) => (
                <div key={i} class="line">
                  {line.map(piece => (piece.wrong ? <mark>{piece.text}</mark> : piece.text))}
                  {'\u200b'}
                </div>
              ))}
        </Pane>
      )}
      {comment && (number ? <Pane label="Checker" text={comment} wide /> : <pre>{comment.slice(0, LONG)}</pre>)}
    </div>
  );
}

/** Whether there is nothing left to do, from now or from an earlier session. A later submission counts for more. */
const isDone = ({ problem, submission, status }: StatementState) =>
  Boolean(problem.source) && !problem.again && (submission ? submission.phase === 'accepted' : status === 'solved');

/** What the menu goes by. */
const menuContext = (state: StatementState) => {
  const { problem, run, saved, html, offers } = state;
  return {
    webviewSection: 'question',
    question: problem.id,
    started: Boolean(problem.source),
    done: isDone(state),
    running: run.phase === 'compiling' || run.phase === 'running',
    readable: html !== '',
    saved,
    ...offers,
  };
};

/** What there is to do with a problem, with the same main action as in the sidebar. */
function Actions(state: StatementState) {
  const { problem, run, submission } = state;
  const busy = run.phase === 'compiling' || run.phase === 'running';
  if (!problem.source) {
    return (
      <Button primary onClick={() => send({ type: 'start' })}>
        Start solving
      </Button>
    );
  }
  if (isDone(state)) {
    return <Verdict submission={submission ?? { problemId: problem.id, phase: 'accepted', text: 'Accepted' }} />;
  }
  return (
    <>
      <Button onClick={() => send({ type: 'submit' })}>Submit</Button>
      <Button primary disabled={!busy && !problem.tests.length} onClick={() => (busy ? command('stop') : send({ type: 'run' }))}>
        {busy ? 'Stop' : 'Run tests'}
      </Button>
    </>
  );
}

function Heading({ state, limits, files }: { state: StatementState; limits: Article['limits']; files: Article['files'] }) {
  const { problem, status, saved } = state;
  const done = isDone(state);
  return (
    <>
      <div class="top">
        <div class="names">
          <Title text={problemHeading(problem)}>
            <Star saved={saved} onClick={() => send({ type: 'save' })} />
            <PageLink onClick={() => command('openPage')} />
          </Title>
          <p class="facts">
            <button class="link" title="Show all problems of this contest" onClick={() => send({ type: 'contest' })}>
              {problem.contestName ?? `Contest ${problem.contestId}`}
            </button>
          </p>
        </div>
        <div class="side">
          <div class="actions" role={done ? 'status' : undefined}>
            <Actions {...state} />
            <MenuButton />
          </div>
          <div class="latest" role="status">
            {state.submission && !done && <Verdict submission={state.submission} />}
          </div>
        </div>
      </div>
      {state.submission?.failure && <Failed {...state.submission.failure} />}
      <dl class="details">
        {((status === 'solved' && !done) || problem.abandoned) && <Fact name="Status">{status === 'solved' ? 'Solved' : 'Abandoned'}</Fact>}
        {problem.rating && (
          <Fact name="Rating">
            <Rating value={problem.rating} />
          </Fact>
        )}
        {problem.timeLimitMs && <Fact name="Time limit">{inSeconds(problem.timeLimitMs)}</Fact>}
        {problem.memoryLimitMb && <Fact name="Memory limit">{problem.memoryLimitMb} MB</Fact>}
        {files.input && <Fact name="Input file">{files.input}</Fact>}
        {files.output && <Fact name="Output file">{files.output}</Fact>}
        {limits.length > 0 && (
          <Fact name="Input limits">
            {limits.map(limit => (
              <span key={limit.tex} class="limit" ref={node => node?.replaceChildren(limitElement(limit))} />
            ))}
          </Fact>
        )}
      </dl>
    </>
  );
}

const Topics = ({ tags, chosen }: { tags: string[]; chosen: string[] }) => (
  <details class="topics">
    <summary>Topics</summary>
    {tags.map(tag => {
      const on = chosen.includes(tag);
      return (
        <button key={tag} class="topic" aria-pressed={on} title={on ? 'Remove from the filters' : 'Filter problems by this topic'} onClick={() => send({ type: 'filter', tag, on: !on })}>
          {tag}
        </button>
      );
    })}
  </details>
);

const Missing = ({ page }: { page?: PageLoad }) => (
  <div class="missing">
    {!page ? (
      <Button onClick={() => command('showStatement')}>Load statement</Button>
    ) : page.phase === 'loading' ? (
      <p role="status">Loading from Codeforces…</p>
    ) : (
      <>
        <p>{page.text}</p>
        <Button onClick={() => command('showStatement')}>Try again</Button>
      </>
    )}
  </div>
);

/** Runs all tests, those of the user included. What went wrong before any of them ran is told in full in the Solve view. */
function RunAll({ run, disabled }: { run: RunState; disabled: boolean }) {
  const busy = run.phase === 'compiling' || run.phase === 'running';
  const problem = run.phase === 'compile-error' ? "Didn't compile" : run.phase === 'helper-error' ? run.title : '';
  return (
    <>
      <span class="bad" role="status">
        {problem}
      </span>
      <Button disabled={disabled} onClick={() => (busy ? command('stop') : send({ type: 'run' }))}>
        {busy ? 'Stop' : 'Run tests'}
      </Button>
    </>
  );
}

function SampleHead({ id, name, run, result }: { id: string; name: string; run: RunState; result?: TestResult }) {
  const pending = (run.phase === 'compiling' || run.phase === 'running') && run.pending?.includes(id);
  const failed = isFailure(result);
  return (
    <>
      <span class="sample-name">{name}</span>
      <span class={`verdict ${failed ? 'bad' : result?.outcome === 'passed' ? 'good' : ''}`} role="status">
        {pending ? (
          <>
            <Icon name="loading" spin />
            {run.phase === 'compiling' ? 'Compiling…' : 'Running…'}
          </>
        ) : result ? (
          <>
            {result.outcome !== 'stopped' && <Icon name={failed ? 'error' : result.outcome === 'passed' ? 'pass-filled' : 'circle-large-filled'} />}
            {OUTCOMES[result.outcome]}
          </>
        ) : null}
      </span>
      <IconButton icon="play" label={`Run ${name}`} onClick={() => send({ type: 'run', id })} />
    </>
  );
}

/** Puts the output of the last run on the sample it belongs to, if that failed. */
function showOutput(sample: Sample, result: TestResult | undefined) {
  sample.element.querySelector('.yours')?.remove();
  sample.element.classList.toggle('failed', isFailure(result));
  if (!result || !isFailure(result)) return;

  const expected = state!.problem.tests.find(test => sameInput(test.input, sample.input))?.expected ?? '';
  const output = result.stdout.slice(0, 20_000);
  const pre = element('pre');
  // What the checker or judge objects to need not be where the output differs.
  pre.style.whiteSpace = result.by ? 'pre-wrap' : '';
  if (result.by) pre.append([result.note, result.message].filter(Boolean).join('\n').slice(0, 4000) || result.stderr.trim().slice(0, 4000) || output);
  else if (!output.trim()) pre.append(result.stderr.trim().slice(0, 4000) || '(empty stdout)');
  else {
    for (const line of markOutput(expected, output, result.real)) {
      pre.append(element('div', 'line', ...line.map(piece => (piece.wrong ? element('mark', '', piece.text) : piece.text)), '\u200b'));
    }
  }
  const label = result.by ? (result.by === 'judge' ? 'Judge' : 'Checker') : result.exit ? `Your output (${result.exit})` : 'Your output';
  sample.element.append(element('div', 'pane yours', element('div', 'pane-label', label, ...(result.by ? [] : [copyButton(result.stdout, copy, 'Copy your output')])), pre));
}

function update(next: StatementState) {
  const { problem, html, run } = next;
  const other = state?.problem.id !== problem.id;
  const changed = other || state!.html !== html;
  if (state && changed) positions.set(state.problem.id, window.scrollY);
  state = next;
  document.documentElement.style.setProperty('--text-size', String(next.textSize));
  document.body.dataset.vscodeContext = JSON.stringify(menuContext(next));
  render(<Bar state={next} />, bar);

  if (changed) {
    hide();
    article = html ? buildArticle(html, next.pictures, copy) : undefined;
    if (other) {
      // Lets the notes save what was just typed.
      for (const part of page.children) render(null, part);
      page.replaceChildren(element('div', 'heading'), article?.body ?? element('div'), element('div', 'footer'));
    } else {
      // Someone may be typing in the notes, so those stay.
      render(null, page.children[1]);
      page.children[1].replaceWith(article?.body ?? element('div'));
    }
  }
  const [heading, body, footer] = page.children;
  render(<Heading state={next} limits={article?.limits ?? []} files={article?.files ?? {}} />, heading);
  if (!article) render(<Missing page={next.page} />, body);
  render(
    <>
      {article && problem.tags?.length ? <Topics tags={problem.tags} chosen={next.filterTags} /> : null}
      {next.notes !== undefined && <Notes text={next.notes} onSave={(text, base) => send({ type: 'notes', id: problem.id, text, base })} />}
    </>,
    footer,
  );

  const results = run.phase === 'running' || (run.phase === 'done' && !run.stale) ? run.results : {};
  const names = testNames(problem.tests);
  for (const sample of article?.samples ?? []) {
    const test = problem.tests.find(test => sameInput(test.input, sample.input));
    const result = test && results[test.id];
    render(problem.source && test ? <SampleHead id={test.id} name={names.get(test.id)!} run={run} result={result} /> : null, sample.head);
    showOutput(sample, result);
  }
  if (article) render(problem.source ? <RunAll run={run} disabled={!problem.tests.length} /> : null, article.tools);
  if (changed) window.scrollTo(0, positions.get(problem.id) ?? 0);
  showTitle();
}

/** The bar names the problem once its heading has scrolled away. */
function showTitle() {
  const title = page.querySelector('h1');
  bar.classList.toggle('scrolled', title !== null && title.getBoundingClientRect().bottom < bar.offsetHeight);
}

// Codeforces links stay in VS Code. Others go wherever VS Code sends links.
document.addEventListener('click', event => {
  const link = (event.target as Element).closest<HTMLAnchorElement>('a[href]');
  if (!link || !/(^|\.)codeforces\.com$/.test(link.hostname)) return;
  event.preventDefault();
  event.stopPropagation();
  send({ type: 'link', url: link.href });
}, true);
window.addEventListener('scroll', showTitle, { passive: true });
window.addEventListener('message', event => {
  const state = event.data as StatementState;
  // VS Code hands this back when it restores the page after a restart.
  vscode.setState({ contestId: state.problem.contestId, index: state.problem.index, file: state.file });
  update(state);
});
send({ type: 'ready' });
