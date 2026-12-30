import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';

export type Post<State> = (state: State) => void;

const distOf = (extensionUri: vscode.Uri) => vscode.Uri.joinPath(extensionUri, 'dist');

/** Sets which folders a page may show files from, besides its own parts. Changing that later loads the page again. */
export function allowFolders(webview: vscode.Webview, extensionUri: vscode.Uri, folders: string[]) {
  webview.options = { enableScripts: true, localResourceRoots: [distOf(extensionUri), ...folders.map(folder => vscode.Uri.file(folder))] };
}

/** Builds the page for one of our webviews and locks it down to its own scripts. */
export function setUpWebview(webview: vscode.Webview, extensionUri: vscode.Uri, name: string, folders: string[] = []) {
  const dist = distOf(extensionUri);
  allowFolders(webview, extensionUri, folders);
  const uri = (...path: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(dist, ...path));
  const nonce = randomBytes(16).toString('base64');
  const policy = [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `font-src ${webview.cspSource}`,
    'img-src https: data:',
  ].join('; ');
  webview.html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${uri('codicons', 'codicon.css')}">
<link rel="stylesheet" href="${uri(`${name}.css`)}">
</head>
<body class="${name}">
<main id="root"></main>
<script nonce="${nonce}" src="${uri(`${name}.js`)}"></script>
</body>
</html>`;
}

/** A sidebar view that always shows the latest state, however often VS Code recreates it. */
export class SidebarView<State, Message extends { type: string }> implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private ready = false;
  private waiting: unknown[] = [];
  private subtitle?: string;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly name: string,
    private readonly state: () => State,
    private readonly onMessage: (message: Message) => void,
    /** Sent once when the page is ready, ahead of the state. */
    private readonly preamble?: () => unknown,
  ) {}

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view;
    this.ready = false;
    view.description = this.subtitle;
    view.webview.onDidReceiveMessage((message: Message) => {
      if (message.type === 'ready') {
        this.ready = true;
        if (this.preamble) this.post(this.preamble());
        this.update();
        for (const early of this.waiting.splice(0)) this.post(early);
      }
      this.onMessage(message);
    });
    view.onDidDispose(() => (this.view = undefined));
    setUpWebview(view.webview, this.extensionUri, this.name);
  }

  update() {
    if (this.view && this.ready) this.post(this.state());
  }

  get visible() {
    return this.view?.visible ?? false;
  }

  post(message: unknown) {
    if (this.view && this.ready) void this.view.webview.postMessage(message);
  }

  /** Like `post`, but waits for the page if it is still loading. */
  send(message: unknown) {
    if (this.view && this.ready) this.post(message);
    else this.waiting.push(message);
  }

  /** Muted text beside the view's title. */
  set description(text: string | undefined) {
    this.subtitle = text;
    if (this.view) this.view.description = text;
  }

  set badge(badge: vscode.ViewBadge | undefined) {
    if (this.view) this.view.badge = badge;
  }
}
