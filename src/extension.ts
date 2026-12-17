import * as vscode from 'vscode';
import { Auth } from './auth.js';
import { currentBackend, currentMusePath } from './config.js';
import { cliStatus } from './muse-cli.js';
import { MuseChatProvider } from './provider.js';

const REFRESH_INTERVAL_MS = 30 * 60 * 1000;

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel('Muse Code', { log: true });
  const auth = new Auth(context.secrets);
  const provider = new MuseChatProvider(context.globalState, auth, log);
  const timer = setInterval(() => void provider.refresh(), REFRESH_INTERVAL_MS);

  log.info(`Muse Code backend: ${currentBackend()}${currentBackend() === 'muse-cli' ? ' (requested contributor lane: off)' : ' (contributor: model-ID filtering only)'}.`);
  context.subscriptions.push(
    log,
    new vscode.Disposable(() => clearInterval(timer)),
    vscode.lm.registerLanguageModelChatProvider('muse-code', provider),
    auth.onDidChange(() => provider.sessionChanged()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('museCode.backend') || e.affectsConfiguration('museCode.musePath')) provider.sessionChanged();
    }),
    vscode.commands.registerCommand('museCode.signIn', () => signIn(auth)),
    vscode.commands.registerCommand('museCode.signOut', () => auth.signOut()),
    vscode.commands.registerCommand('museCode.manage', () => manage(auth, provider, log)),
  );
  void provider.refresh();
}

async function signIn(auth: Auth): Promise<void> {
  if (currentBackend() === 'muse-cli') {
    await vscode.window.showInformationMessage('CLI backend: run "muse login" in a terminal. The CLI owns authentication; this extension never reads its credentials.');
    return;
  }
  await auth.signIn();
}

async function manage(auth: Auth, provider: MuseChatProvider, log: vscode.LogOutputChannel): Promise<void> {
  const session = await auth.getSession();
  const backend = currentBackend();
  let title: string;
  if (backend === 'muse-cli') {
    const status = await cliStatus(currentMusePath());
    title = status.found
      ? `Muse Code: backend muse-cli (${status.detail})`
      : `Muse Code: backend muse-cli — ${status.detail} Run "muse login" in a terminal.`;
  } else if (session) {
    title = `Muse Code: backend direct, signed in${session.email ? ` as ${session.email}` : ''}. Contributor: model-ID filtering only.`;
  } else {
    title = 'Muse Code: backend direct, signed out. Contributor: model-ID filtering only.';
  }
  const actions: Record<string, () => unknown> = backend === 'muse-cli'
    ? { 'Refresh Models': () => provider.refresh(), 'Sign In (CLI guidance)': () => signIn(auth) }
    : session
      ? { 'Refresh Models': () => provider.refresh(), 'Sign Out': () => auth.signOut() }
      : { 'Sign In': () => signIn(auth) };
  actions['Show Logs'] = () => log.show();
  const choice = await vscode.window.showQuickPick(Object.keys(actions), { title });
  if (choice) await actions[choice]();
}
