import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { assertContributorFlagSupported, museChildEnv } from './contributor.js';

export type Backend = 'direct' | 'muse-cli';

export interface ResolvedMuseBinary {
  command: string;
  shell: boolean;
}

export interface CliStatus {
  found: boolean;
  command: string;
  version?: string;
  contributorFlag: boolean;
  detail: string;
}

const CMD_EXTENSIONS = new Set(['.cmd', '.bat']);

// On Windows, spawning a .cmd shim without a shell fails; prefer the
// sibling PE executable when present (same approach as opencode-muse).
export function resolveMuseBinary(museBin: string, platform: NodeJS.Platform = process.platform): ResolvedMuseBinary {
  if (platform !== 'win32') return { command: museBin, shell: false };
  const ext = extname(museBin).toLowerCase();
  if (CMD_EXTENSIONS.has(ext)) {
    const dir = dirname(museBin);
    const versioned = versionedPe(dir);
    if (versioned) return { command: versioned, shell: false };
    const direct = join(dir, 'muse.exe');
    if (existsSync(direct)) return { command: direct, shell: false };
    return { command: museBin, shell: true };
  }
  return { command: museBin, shell: false };
}

function versionedPe(dir: string): string | undefined {
  try {
    const version = readFileSync(join(dir, '.muse-version'), 'utf8').trim();
    if (!version || /[/\\]|\.\./.test(version)) return undefined;
    const candidate = join(dir, `muse-bin-${version}.exe`);
    return existsSync(candidate) ? candidate : undefined;
  } catch {
    return undefined;
  }
}

// Async spawn: never block the Extension Host waiting on the CLI.
function museVersion(museBin: string): Promise<string | undefined> {
  const resolved = resolveMuseBinary(museBin);
  return new Promise((resolve) => {
    const child = spawn(resolved.command, ['--version'], {
      env: museChildEnv(process.env),
      ...(resolved.shell ? { shell: true } : {}),
    });
    let stdout = '';
    const timer = setTimeout(() => { child.kill(); resolve(undefined); }, 10_000);
    child.stdout.on('data', (d: Buffer) => { stdout += d.toString(); });
    child.on('error', () => { clearTimeout(timer); resolve(undefined); });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0 ? stdout.split('\n')[0]?.trim() || undefined : undefined);
    });
  });
}

export async function cliStatus(museBin: string): Promise<CliStatus> {
  const resolved = resolveMuseBinary(museBin);
  const version = await museVersion(museBin);
  if (!version) return { found: false, command: resolved.command, contributorFlag: false, detail: 'Muse CLI not found on PATH. Install Muse Code or set museCode.musePath.' };
  try {
    await assertContributorFlagSupported(resolved.command);
    return { found: true, command: resolved.command, version, contributorFlag: true, detail: `${version}; --contributor-mode supported (requested lane: off).` };
  } catch (error) {
    return { found: true, command: resolved.command, version, contributorFlag: false, detail: (error as Error).message };
  }
}
