import { render } from 'preact';
import type { ContestMessage, ContestRow, ContestState } from '../src/messages';
import { Button, Icon, Rating, vscode } from './shared';
import './contest.css';

const send = (message: ContestMessage) => vscode.postMessage(message);

function Row({ problem }: { problem: ContestRow }) {
  const { id, index, name, rating, solvedCount, status, tries, started } = problem;
  const wrong = tries > 0 && `${tries} wrong ${tries === 1 ? 'try' : 'tries'}`;
  const progress = status !== 'solved' && (wrong || (started && 'Started'));
  const label = status === 'solved' ? 'Solved' : status === 'tried' ? 'Tried' : started ? 'Started' : 'Not started';
  return (
    <tr onClick={() => send({ type: 'open', id })}>
      <td class={`state ${status ?? ''}`}>
        <span role="img" aria-label={label} title={label}>
          <Icon name={status === 'solved' ? 'pass-filled' : status === 'tried' || started ? 'circle-large-filled' : 'circle-large'} />
        </span>
      </td>
      <td class="name">
        <button class="open">
          {index}. {name}
        </button>
      </td>
      <td class="progress">{progress}</td>
      <td class="number">{rating ? <Rating value={rating} /> : solvedCount !== undefined && <span title={`Solved by ${solvedCount.toLocaleString('en')}`}>×{solvedCount.toLocaleString('en')}</span>}</td>
    </tr>
  );
}

function Contest({ name, time, problems, complete, page }: ContestState) {
  const solved = problems.filter(({ status }) => status === 'solved').length;
  const facts = [time, complete && problems.length > 0 && `${solved} of ${problems.length} solved`].filter(Boolean);
  return (
    <>
      <header>
        <h1>{name}</h1>
        <Button onClick={() => send({ type: 'browse' })}>Open on Codeforces</Button>
      </header>
      {facts.length > 0 && <p class="facts">{facts.join(' · ')}</p>}
      {problems.length > 0 && (
        <table>
          <tbody>
            {problems.map(problem => (
              <Row key={problem.id} problem={problem} />
            ))}
          </tbody>
        </table>
      )}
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
