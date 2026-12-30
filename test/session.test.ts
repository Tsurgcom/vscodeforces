import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Account, arrive, isFormAt, leave, NeedsCheck, NeedsPerson, type PageForm, type PageState, proven, send, type Visit } from '../src/session';

const FORM = 'https://codeforces.com/problemset/submit/4/A';

/** A little Codeforces: remembers who is signed in and where the visitor is. */
class Site implements Visit {
  log: string[] = [];
  path = '/problemset/submit/4/A';
  error?: string;
  proof: PageState['proof'] = 'none';
  /** How many times the form comes back because of the check. */
  refusals = 0;
  refused = false;
  language: string | undefined = 'PyPy';
  after: 'taken' | 'refused' | 'form' = 'taken';
  constructor(
    public handle: string | undefined,
    private readonly password = 'right',
    /** Where Codeforces sends someone who may not see the form. */
    private readonly elsewhere = '/',
  ) {}

  async state(): Promise<PageState> {
    if (this.path.includes('submit') && !this.handle) this.path = this.elsewhere;
    if (this.path === '/enter' && this.handle) this.path = '/';
    const bare = this.path === '/contest/1/problems';
    return {
      ready: true, loaded: true, checking: false, sent: false, problems: [], proof: this.proof, proofRefused: this.refused, error: this.error,
      path: this.path, handle: bare ? undefined : this.handle, signedOut: !bare && !this.handle,
      hasForm: this.path.includes('submit'), signInForm: this.path === '/enter', submissionId: this.path === '/my' ? 77 : undefined,
    };
  }
  async go(url: string) {
    this.path = new URL(url).pathname;
    this.log.push(`go ${this.path}`);
  }
  async run<T>(expression: string): Promise<T> {
    const [, name, argument] = /CodeforcesPage\.(\w+)\((.*)\)$/s.exec(expression)!;
    this.log.push(name);
    if (name === 'signOut') this.handle = undefined, (this.path = '/');
    if (name === 'signIn') {
      const { handle, password } = JSON.parse(argument);
      this.error = password === this.password ? undefined : 'Invalid handle/email or password';
      if (!this.error) this.handle = handle, (this.path = '/');
    }
    if (name === 'fill') return { language: this.language, exact: true } as T;
    if (name === 'press') {
      if (this.proof === 'waiting') return false as T;
      this.refused = this.refusals-- > 0;
      this.error = this.refused ? 'Please complete the anti-bot verification' : undefined;
      if (this.refused) return true as T;
      if (this.after === 'taken') this.path = '/my';
      if (this.after === 'refused') this.error = 'You have submitted exactly the same code before';
    }
    return true as T;
  }
}

const account = (...passwords: (string | undefined)[]) => {
  const refusals: (string | undefined)[] = [];
  const me: Account = { handle: 'me', password: async refusal => (refusals.push(refusal), passwords.shift()) };
  return { me, refusals };
};
const go = (site: Site, me: Account) => arrive(site, FORM, me, true, 1);
const form: PageForm = { contestId: 4, index: 'A', code: 'x', submitAs: ['PyPy'] };

test('someone who is signed in is never asked for a password', async () => {
  const { me, refusals } = account('right');
  const site = new Site('Me');
  assert.equal((await go(site, me)).hasForm, true);
  assert.deepEqual([site.log, refusals], [[], []]);
});

test('signs in and comes back to the form', async () => {
  const { me } = account('right');
  const site = new Site(undefined);
  assert.equal((await go(site, me)).handle, 'me');
  assert.deepEqual(site.log, ['go /enter', 'signIn', 'go /problemset/submit/4/A']);
});

test('signs in from a page that does not say who is signed in', async () => {
  const { me } = account('right');
  assert.equal((await go(new Site(undefined, 'right', '/contest/1/problems'), me)).hasForm, true);
});

test('asks again after a wrong password, with the reason', async () => {
  const { me, refusals } = account('wrong', 'right');
  assert.equal((await go(new Site(undefined), me)).handle, 'me');
  assert.deepEqual(refusals, [undefined, 'Invalid handle/email or password']);
});

test('switches accounts, but only with a password for the new one', async () => {
  const site = new Site('other');
  assert.equal((await go(site, account('right').me)).handle, 'me');
  const kept = new Site('other');
  await assert.rejects(go(kept, account(undefined).me), NeedsPerson);
  assert.deepEqual([kept.handle, kept.log], ['other', []]);
});

test('gives up on a problem without a form', async () => {
  const site = new Site('me');
  site.path = '/';
  site.go = async () => void site.log.push('go');
  await assert.rejects(go(site, account().me), /no submit form/);
});

test('sends the form once and reports the submission', async () => {
  const site = new Site('me');
  assert.deepEqual(await send(site, form, 1), { id: 77 });
  assert.deepEqual(site.log, ['fill', 'press']);
});

test('passes on why Codeforces refused, and never sends twice', async () => {
  const site = new Site('me');
  site.after = 'refused';
  await assert.rejects(send(site, form, 1), /exactly the same code/);
  assert.equal(site.log.filter(entry => entry === 'press').length, 1);
});

test('leaves an unknown language and odd forms to the user', async () => {
  const site = new Site('me');
  site.language = undefined;
  await assert.rejects(send(site, form, 1), NeedsPerson);
  assert.deepEqual(site.log, ['fill']);
  const again = new Site('me');
  again.after = 'form';
  await assert.rejects(send(again, form, 1), NeedsPerson);
});

test('waits for the check, and sends by itself once it has passed', async () => {
  const site = new Site('me');
  site.proof = 'waiting';
  await assert.rejects(send(site, form, 1, ms => { if (ms > 30) throw new NeedsCheck(); }), NeedsCheck);
  assert.ok(!site.log.includes('press'), 'nothing is sent before that');
  setTimeout(() => (site.proof = 'passed'), 40);
  assert.deepEqual(await send(site, form, 1, () => {}), { id: 77 });
  assert.equal(site.log.filter(entry => entry === 'press').length, 1);
});

test('a check that expires at the last moment is waited for again', async () => {
  const site = new Site('me');
  site.proof = 'passed';
  const { run } = site;
  let expired = false;
  site.run = async <T>(expression: string) => {
    if (expression.includes('press') && !expired) {
      expired = true;
      site.proof = 'waiting';
      setTimeout(() => (site.proof = 'passed'), 20);
    }
    return run.call(site, expression) as Promise<T>;
  };
  assert.deepEqual(await send(site, form, 1, () => {}), { id: 77 });
  assert.equal(site.log.filter(entry => entry === 'press').length, 2);
});

test('sends again when Codeforces refuses the check, but not for ever', async () => {
  const site = new Site('me');
  site.proof = 'passed';
  site.refusals = 2;
  assert.deepEqual(await send(site, form, 1), { id: 77 });
  assert.deepEqual(site.log, ['fill', 'press', 'fill', 'press', 'fill', 'press']);

  const never = new Site('me');
  never.proof = 'passed';
  never.refusals = 99;
  await assert.rejects(send(never, form, 1), /nothing was submitted/);
  assert.equal(never.log.filter(entry => entry === 'press').length, 4);
});

test('a check that never loads does not hold things up for ever', async () => {
  const site = new Site('me');
  site.proof = 'loading';
  await assert.rejects(proven(site, 1, () => {}, false, 20), /did not load/);
  setTimeout(() => (site.proof = 'passed'), 10);
  await proven(site, 1, () => {}, false, 5000);
});

test('the form of another contest does not do', async () => {
  const at = (path: string, url: string) => isFormAt(path, `https://codeforces.com${url}`);
  assert.ok(at('/contest/4/submit', '/contest/4/submit/A'));
  assert.ok(at('/contest/4/submit/A', '/contest/4/submit/A'));
  assert.ok(at('/problemset/submit', '/problemset/submit/4/A'));
  for (const path of ['/contest/999/submit', '/contest/4/submitted', '/contest/4', '/enter']) assert.ok(!at(path, '/contest/4/submit/A'), path);

  const site = new Site('me');
  site.go = async () => void (site.path = '/contest/999/submit');
  site.path = '/contest/999/submit';
  await assert.rejects(arrive(site, 'https://codeforces.com/contest/4/submit/A', account('right').me, true, 1), /no submit form/);
});

test('a password is only taken for right once it has signed in', async () => {
  const site = new Site('me');
  const { me, refusals } = account('wrong', 'right');
  await arrive(site, 'https://codeforces.com/', me, false, 1, true);
  assert.deepEqual(refusals, [undefined, 'Invalid handle/email or password']);
  assert.ok(site.log.includes('signOut'));
});

test('removing an account signs it out, and nobody else', async () => {
  const visit = (handle: string | undefined) => {
    const site = new Site(handle);
    site.path = '/';
    return site;
  };
  const mine = visit('Me');
  assert.ok(await leave(mine, 'me', 1));
  assert.deepEqual([mine.handle, mine.log], [undefined, ['signOut']]);

  for (const handle of ['other', undefined]) {
    const site = visit(handle);
    assert.ok(await leave(site, 'me', 1));
    assert.deepEqual([site.handle, site.log], [handle, []]);
  }

  const stuck = visit('me');
  stuck.run = async <T>() => true as T;
  assert.equal(await leave(stuck, 'me', 1), false);
});

test('says so when Codeforces is down', async () => {
  const site = new Site('me', 'right', '/');
  site.path = '/';
  site.go = async () => {};
  const { state } = site;
  site.state = async () => ({ ...(await state.call(site)), handle: undefined, signedOut: false, failure: 502 });
  await assert.rejects(go(site, account('right').me), /Codeforces answered with an error \(502\)/);
});

test('an error page after sending says nothing, and that at once', async () => {
  const site = new Site('me');
  const { state, run } = site;
  let failure: number | undefined;
  site.state = async () => ({ ...(await state.call(site)), ...(failure && { failure, hasForm: false }) });
  site.run = async <T>(expression: string) => {
    if (expression.includes('press')) failure = 502;
    return run.call(site, expression) as Promise<T>;
  };
  site.after = 'form';
  const started = Date.now();
  assert.equal(await send(site, form, 1), undefined);
  assert.ok(Date.now() - started < 5000);
});
