import * as vscode from 'vscode';
import type { Api, ApiUser } from './api';
import { plain } from './model';

const KNOWN = 'accounts';
const OPTED_OUT = 'withoutAccount';

const settings = () => vscode.workspace.getConfiguration('codeforces');
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

type Pick = vscode.QuickPickItem & { user?: ApiUser; action?: 'add' | 'none' };

const passwordKey = (handle: string) => `password:${handle.toLowerCase()}`;

/**
 * The Codeforces accounts used on this computer. The active one is the
 * `codeforces.handle` setting; the rest are remembered for switching.
 * A password is optional. It lives in VS Code's secret storage, which the system
 * keychain encrypts, and never in the settings.
 */
export class Accounts {
  constructor(
    private readonly memory: vscode.Memento,
    private readonly secrets: vscode.SecretStorage,
    private readonly api: Api,
    private readonly onForget: (handle: string) => Promise<void>,
    private readonly show: (url: string) => Promise<void>,
    /** Signs in to Codeforces, asking for the password as needed. False if the user gave up. */
    private readonly signIn: (handle: string) => Promise<boolean>,
  ) {}

  get handle(): string {
    return settings().get('handle', '').trim();
  }

  /** What is known about the active account. Works offline once it has been seen. */
  get active(): ApiUser | undefined {
    const { handle } = this;
    return handle ? (this.known.find(user => same(user.handle, handle)) ?? { handle }) : undefined;
  }

  /** The user chose to go without an account, so none is added behind their back. */
  get optedOut(): boolean {
    return this.memory.get(OPTED_OUT, false);
  }

  isActive(handle: string) {
    return same(handle, this.handle);
  }

  async password(handle: string): Promise<string | undefined> {
    return this.secrets.get(passwordKey(handle));
  }

  async savePassword(handle: string, password: string) {
    await this.secrets.store(passwordKey(handle), password);
  }

  async forgetPassword(handle: string) {
    await this.secrets.delete(passwordKey(handle));
  }

  /** Asks for a password. `refusal` is what Codeforces said about the last one. */
  askPassword(handle: string, refusal?: string): Promise<string | undefined> {
    const input = vscode.window.createInputBox();
    input.title = `Sign in to Codeforces as ${handle}`;
    input.placeholder = 'Password';
    input.prompt = 'Saved encrypted on this computer and sent only to codeforces.com.';
    input.password = true;
    input.ignoreFocusOut = true;
    input.validationMessage = refusal;
    return new Promise(resolve => {
      input.onDidChangeValue(() => (input.validationMessage = undefined));
      input.onDidAccept(() => {
        if (!input.value) return;
        resolve(input.value);
        input.hide();
      });
      input.onDidHide(() => {
        resolve(undefined);
        input.dispose();
      });
      input.show();
    });
  }

  private get known() {
    return this.memory.get<ApiUser[]>(KNOWN, []);
  }

  /** Adds an account to the list, or refreshes its rating and rank. */
  async remember({ handle, rating, rank, maxRating, titlePhoto }: ApiUser) {
    const user = { handle, rating, rank, maxRating, titlePhoto };
    const { known } = this;
    const position = known.findIndex(other => same(other.handle, handle));
    if (position < 0) known.push(user);
    else known[position] = user;
    await this.memory.update(KNOWN, known);
  }

  async use(handle: string) {
    await this.memory.update(OPTED_OUT, !handle || undefined);
    // A folder can set its own handle. Change it there, or the switch would have no effect.
    const inFolder = settings().inspect('handle')?.workspaceValue !== undefined;
    const target = inFolder ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
    await settings().update('handle', handle || (inFolder ? '' : undefined), target);
  }

  /** Looks the handle up first, so a typo never becomes an account. */
  async add(handle: string, cancelled = () => false): Promise<string | undefined> {
    const user = await this.api.user(handle);
    if (cancelled()) return undefined;
    await this.remember(user);
    await this.use(user.handle);
    return user.handle;
  }

  /** Asks for a handle until one exists or the user gives up. */
  async askToAdd(): Promise<string | undefined> {
    const input = vscode.window.createInputBox();
    input.title = 'Add Codeforces account';
    input.placeholder = 'Handle, such as tourist';
    input.prompt = 'You can sign in with your password next, or skip that.';
    let hidden = false;
    return new Promise(resolve => {
      input.onDidChangeValue(() => (input.validationMessage = undefined));
      input.onDidAccept(async () => {
        const handle = input.value.trim().replace(/^.*\/profile\//, '');
        if (!handle || input.busy) return;
        input.busy = true;
        input.enabled = false;
        try {
          resolve(await this.add(handle, () => hidden));
          input.hide();
        } catch (error) {
          if (hidden) return;
          const message = error instanceof Error ? error.message : String(error);
          input.validationMessage = /not found/i.test(message) ? `There is no Codeforces user "${handle}".` : message;
        } finally {
          if (!hidden) {
            input.busy = false;
            input.enabled = true;
          }
        }
      });
      input.onDidHide(() => {
        hidden = true;
        resolve(undefined);
        input.dispose();
      });
      input.show();
    });
  }

  /** Adds an account, with its password if the user wants to give it. */
  async addAndSignIn(): Promise<void> {
    const handle = await this.askToAdd();
    if (handle) await this.signIn(handle);
  }

  /** The account switcher. */
  async manage(): Promise<void> {
    if (!this.known.length && !this.handle) return this.addAndSignIn();
    const profile = { iconPath: new vscode.ThemeIcon('link-external'), tooltip: 'Open profile' };
    const forget = { iconPath: new vscode.ThemeIcon('trash'), tooltip: 'Remove from this computer' };
    const key = { iconPath: new vscode.ThemeIcon('key'), tooltip: 'Sign in with password' };
    const forgetKey = { iconPath: new vscode.ThemeIcon('lock'), tooltip: 'Forget password' };
    const picker = vscode.window.createQuickPick<Pick>();
    const fill = async () => {
      const { active, known } = this;
      const users = active && !known.some(user => this.isActive(user.handle)) ? [active, ...known] : known;
      const saved = await Promise.all(users.map(user => this.password(user.handle)));
      const items = users.map(
        (user, i): Pick => ({
          user,
          label: `$(${this.isActive(user.handle) ? 'check' : 'account'}) ${user.handle}`,
          description: saved[i] ? `${describe(user)}, password saved` : describe(user),
          buttons: [saved[i] ? forgetKey : key, profile, forget],
        }),
      );
      const extra: Pick[] = [{ label: '', kind: vscode.QuickPickItemKind.Separator }, { label: '$(add) Add account', action: 'add' }];
      if (this.handle) extra.push({ label: '$(circle-slash) Continue without an account', action: 'none' });
      picker.items = [...items, ...extra];
      picker.activeItems = items.filter(item => item.user && this.isActive(item.user.handle));
    };
    picker.title = 'Codeforces accounts';
    picker.placeholder = 'Switch to an account';
    picker.onDidHide(() => picker.dispose());
    // These run outside any command, so nothing else would show their errors.
    const safely = <A>(action: (argument: A) => Promise<unknown>) => (argument: A) =>
      void action(argument).catch(error => vscode.window.showErrorMessage(plain(error instanceof Error ? error.message : String(error))));
    const onButton = async ({ item, button }: vscode.QuickPickItemButtonEvent<Pick>) => {
      const handle = item.user!.handle;
      if (button === profile) {
        picker.hide();
        return this.show(`https://codeforces.com/profile/${encodeURIComponent(handle)}`);
      }
      if (button === key) {
        picker.hide();
        return this.signIn(handle);
      }
      await this.forgetPassword(handle);
      if (button === forgetKey) return fill();
      await this.memory.update(KNOWN, this.known.filter(user => !same(user.handle, handle)));
      if (this.isActive(handle)) await this.use('');
      await this.onForget(handle);
      await fill();
    };
    const onAccept = async () => {
      const [choice] = picker.selectedItems;
      picker.hide();
      if (choice?.action === 'add') await this.addAndSignIn();
      else if (choice?.action === 'none') await this.use('');
      else if (choice?.user) await this.use(choice.user.handle);
    };
    picker.onDidTriggerItemButton(safely(onButton));
    picker.onDidAccept(safely(onAccept));
    await fill();
    picker.show();
  }
}

function describe({ rating, rank, maxRating }: ApiUser): string {
  if (rating === undefined) return 'unrated';
  const best = maxRating !== undefined && maxRating > rating ? `, best ${maxRating}` : '';
  return `${rank}, ${rating}${best}`;
}
