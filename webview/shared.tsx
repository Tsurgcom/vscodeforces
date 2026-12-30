import type { ComponentChildren } from 'preact';
import type { Outcome, SubmissionState, TestResult } from '../src/model';

interface VsCodeApi<Message> {
  postMessage(message: Message): void;
  getState(): any;
  setState(state: unknown): void;
}
declare function acquireVsCodeApi(): VsCodeApi<any>;

export const vscode = acquireVsCodeApi();

export const OUTCOMES: Record<Outcome, string> = {
  passed: 'Passed',
  wrong: 'Wrong answer',
  timeout: 'Too slow',
  crashed: 'Crashed',
  'too-much-output': 'Too much output',
  finished: 'Finished',
  stopped: 'Stopped',
  'checker-failed': 'Checker failed',
  'judge-failed': 'Judge failed',
};

export const isFailure = (result?: TestResult) =>
  result !== undefined && !['passed', 'finished', 'stopped'].includes(result.outcome);

export const seconds = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms % 1000 ? 1 : 0)} s`);

/** Spelled out, for reading. */
export const SUBMISSION_ICONS: Record<SubmissionState['phase'], string> = {
  waiting: 'browser',
  judging: 'loading',
  accepted: 'pass-filled',
  rejected: 'error',
  'gave-up': 'question',
};

export const inSeconds = (ms: number) => `${ms / 1000} ${ms === 1000 ? 'second' : 'seconds'}`;

const TIERS: [number, string][] = [
  [3000, 'legendary'],
  [2400, 'grandmaster'],
  [2100, 'master'],
  [1900, 'candidate'],
  [1600, 'expert'],
  [1400, 'specialist'],
  [1200, 'pupil'],
];

export const tier = (rating: number) => TIERS.find(([from]) => rating >= from)?.[1] ?? 'newbie';

export const Rating = ({ value }: { value: number }) => (
  <span class={`rating ${tier(value)}`} title={`Rating ${value}`}>
    {value}
  </span>
);

export const Icon = ({ name, spin }: { name: string; spin?: boolean }) => (
  <i class={`codicon codicon-${name}${spin ? ' codicon-modifier-spin' : ''}`} aria-hidden="true" />
);

export const IconButton = (props: {
  icon: string;
  label: string;
  onClick: (event: MouseEvent) => void;
  pressed?: boolean;
  disabled?: boolean;
}) => (
  <button class="icon-button" title={props.label} aria-label={props.label} aria-pressed={props.pressed} disabled={props.disabled} onClick={props.onClick}>
    <Icon name={props.icon} />
  </button>
);

/** How the last submission is going, or went. */
export const Verdict = ({ submission: { phase, text, detail } }: { submission: Omit<SubmissionState, 'problemId'> }) => (
  <span class={`submission ${phase}`} title={detail}>
    <Icon name={SUBMISSION_ICONS[phase]} spin={phase === 'judging'} />
    {text}
  </span>
);

/** Takes the place of the buttons. The submission may be from an earlier session. */
export const Accepted = ({ submission }: { submission?: SubmissionState }) => <Verdict submission={submission ?? { phase: 'accepted', text: 'Accepted' }} />;

/** Opens the same menu as a right-click on what is around it, without what VS Code adds to that. */
export const MenuButton = () => (
  <button
    class="icon-button"
    title="More actions"
    aria-label="More actions"
    aria-haspopup="menu"
    data-vscode-context={JSON.stringify({ preventDefaultContextMenuItems: true })}
    onClick={({ currentTarget }) => {
      const { left, bottom } = currentTarget.getBoundingClientRect();
      currentTarget.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: left, clientY: bottom + 2 }));
    }}
  >
    <Icon name="ellipsis" />
  </button>
);

/** A fact and its name, in a `dl` of the class `details`. */
export const Fact = ({ name, children }: { name: string; children: ComponentChildren }) => (
  <>
    <dt>{name}</dt>
    <dd>{children}</dd>
  </>
);

/** A title with buttons, which stay on the line of its last word. Being out of sight, they would leave an empty line otherwise. */
export function Title({ text, children }: { text: string; children: ComponentChildren }) {
  const at = text.lastIndexOf(' ') + 1;
  // A word that may have to be broken itself is left alone.
  const last = text.length - at > 20 ? '' : text.slice(at);
  return (
    <h1 class="title" aria-label={text}>
      {text.slice(0, text.length - last.length)}
      <span class="title-end">
        {last}
        <span class="title-tools">{children}</span>
      </span>
    </h1>
  );
}

/** Beside a title, where it stays out of sight like the star until it is wanted. */
export const PageLink = ({ onClick }: { onClick: () => void }) => (
  <button class="icon-button page-link" title="Open in Codeforces" aria-label="Open in Codeforces" onClick={onClick}>
    <Icon name="link-external" />
  </button>
);

export const Star = ({ saved, onClick, tabIndex }: { saved: boolean; onClick: () => void; tabIndex?: number }) => {
  const label = saved ? 'Remove from Saved' : 'Save';
  return (
    <button class="icon-button star-button" title={label} aria-label={label} aria-pressed={saved} tabIndex={tabIndex} onClick={onClick}>
      <Icon name="star-full" />
    </button>
  );
};

export const Button = (props: {
  children: ComponentChildren;
  onClick: () => void;
  icon?: string;
  primary?: boolean;
  disabled?: boolean;
  title?: string;
}) => (
  <button class={`button${props.primary ? ' primary' : ''}`} title={props.title} disabled={props.disabled} onClick={props.onClick}>
    {props.icon && <Icon name={props.icon} />}
    {props.children}
  </button>
);
