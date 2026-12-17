import * as vscode from 'vscode';
import type { Backend } from './muse-cli.js';

export function currentBackend(): Backend {
  const value = vscode.workspace.getConfiguration('museCode').get<string>('backend', 'direct');
  return value === 'muse-cli' ? 'muse-cli' : 'direct';
}

export function currentMusePath(): string {
  return vscode.workspace.getConfiguration('museCode').get<string>('musePath', 'muse');
}
