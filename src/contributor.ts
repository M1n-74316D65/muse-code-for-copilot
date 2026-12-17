import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';

// Contributor lane for the CLI backend: this fork always requests off.
// Only the `muse serve --contributor-mode` launch flag selects the lane,
// so it is pinned at every spawn and never inferred from model ids.
export type ContributorMode = 'off';

export function contributorServeArgs(mode: ContributorMode = 'off'): [string, ContributorMode] {
  return ['--contributor-mode', mode];
}

export function baseServeArgs(providerId: string, mode: ContributorMode = 'off'): string[] {
  return ['serve', '--provider', providerId, ...contributorServeArgs(mode)];
}

const STRIPPED_CHILD_ENV_KEYS = new Set(['META_API_KEY', 'MUSE_CONTRIBUTOR_MODE']);

// Child env for every Muse process: billing-lane keys never leak in,
// and the CLI never replaces its own binary under a running host.
export function museChildEnv(source: Record<string, string | undefined> = process.env): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (STRIPPED_CHILD_ENV_KEYS.has(key.toUpperCase())) continue;
    cleaned[key] = value;
  }
  cleaned.MUSE_NO_AUTO_UPDATE = '1';
  return cleaned;
}

interface ServeHelpResult {
  stdout: string;
}

export type ServeHelpRunner = (museBin: string) => ServeHelpResult | Promise<ServeHelpResult>;

// Async spawn: never block the Extension Host waiting on the CLI.
function defaultServeHelpRunner(museBin: string): Promise<ServeHelpResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(museBin, ['serve', '--help'], { env: museChildEnv(process.env) });
    let stdout = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('muse serve --help timed out')); }, 15_000);
    child.stdout.on('data', (d: Buffer) => { stdout += d.toString(); });
    child.on('error', () => { clearTimeout(timer); reject(new Error('muse serve --help failed')); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout });
      else reject(new Error('muse serve --help failed'));
    });
  });
}

const flagChecks = new Map<string, Promise<void>>();

function flagCacheKey(museBin: string): string {
  try {
    return `${museBin}@${statSync(museBin).mtimeMs}`;
  } catch {
    return museBin;
  }
}

// Fail closed unless the CLI advertises the flag: never degrade to a
// silently different billing lane. Raw spawn output is never attached.
// Successful checks are cached per binary build (path + mtime); failures are not.
export function assertContributorFlagSupported(
  museBin: string,
  runHelp: ServeHelpRunner = defaultServeHelpRunner,
): Promise<void> {
  const key = flagCacheKey(museBin);
  const cached = flagChecks.get(key);
  if (cached) return cached;
  const check = checkFlag(museBin, runHelp).catch((error: unknown) => {
    flagChecks.delete(key);
    throw error;
  });
  flagChecks.set(key, check);
  return check;
}

async function checkFlag(museBin: string, runHelp: ServeHelpRunner): Promise<void> {
  let stdout = '';
  try {
    stdout = (await runHelp(museBin)).stdout;
  } catch {
    throw new Error(`Cannot confirm ${museBin} supports --contributor-mode ("serve --help" did not run); refusing to start without proof of the requested lane.`);
  }
  if (!stdout.includes('--contributor-mode')) {
    throw new Error(`${museBin} does not advertise --contributor-mode; refusing to start without proof of the requested lane.`);
  }
}
