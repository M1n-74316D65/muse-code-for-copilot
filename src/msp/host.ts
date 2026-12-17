import { spawn } from 'node:child_process';
import { spawnMspConnection, type SpawnedMspConnection, type SpawnMspConnectionOptions } from '@muse-code/sdk';

type SpawnFn = NonNullable<SpawnMspConnectionOptions['spawnFn']>;
import { assertContributorFlagSupported, baseServeArgs, museChildEnv } from '../contributor.js';
import { resolveMuseBinary } from '../muse-cli.js';

export interface MspHostOptions {
  museBin?: string;
  providerId?: string;
  cwd?: string;
  startupTimeoutMs?: number;
}

export type MspNotification = { method: string; params?: Record<string, unknown> };

// Minimal MSP host: one `muse serve` child pinned to contributor off.
// Raw child stderr is never forwarded to logs or errors.
export class MspHost {
  private notificationTaken = false;

  private constructor(
    private readonly spawned: SpawnedMspConnection,
    readonly initializeResult: Record<string, unknown>,
  ) {}

  static async start(options: MspHostOptions = {}): Promise<MspHost> {
    const resolved = resolveMuseBinary(options.museBin ?? 'muse');
    await assertContributorFlagSupported(resolved.command);
    const handshake = spawnMspConnection(spawnOptions(resolved, options));
    try {
      const spawned = await withTimeout(
        handshake.initialize({ clientInfo: { name: 'muse_code_copilot', version: '0.3.0' } }),
        options.startupTimeoutMs ?? 20_000,
      );
      assertSchemaVersion(spawned);
      return new MspHost(spawned, spawned.initializeResult as unknown as Record<string, unknown>);
    } catch (error) {
      try { await handshake.close(); } catch { /* already closed */ }
      if (error instanceof Error && error.message.startsWith('Unsupported MSP')) throw error;
      throw new Error('Muse MSP host failed to start. Check that Muse is installed and signed in ("muse login").');
    }
  }

  get connection(): SpawnedMspConnection['connection'] {
    return this.spawned.connection;
  }

  // Resolves when the underlying connection closes (host death included).
  get closed(): Promise<void> {
    return this.spawned.connection.closed;
  }

  // Served schema fingerprint for drift logging; never a credential.
  get schemaFingerprint(): string | undefined {
    const schema = (this.initializeResult as { schema?: { fingerprint?: string } }).schema;
    return schema?.fingerprint;
  }

  async request(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return this.spawned.connection.request(method, params);
  }

  async command(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.spawned.connection.command(method, params);
  }

  // The SDK keeps a single notification handler: a second registration
  // would silently replace the first, so refuse it loudly.
  onNotification(handler: (n: MspNotification) => void): void {
    if (this.notificationTaken) throw new Error('MspHost notification handler already registered.');
    this.notificationTaken = true;
    this.spawned.connection.onNotification((frame) => {
      handler({ method: (frame as { method: string }).method, params: (frame as { params?: Record<string, unknown> }).params });
    });
  }

  onServerRequest(handler: (req: { method: string; params?: Record<string, unknown> }) => Promise<Record<string, unknown>>): void {
    this.spawned.connection.onServerRequest((frame) => handler(frame as { method: string; params?: Record<string, unknown> }));
  }

  async close(): Promise<void> {
    await closeQuietly(this.spawned);
  }
}

function shellSpawnFn(command: string, argsOrOptions?: readonly string[] | Record<string, unknown>, maybeOptions?: Record<string, unknown>): ReturnType<typeof spawn> {
  if (Array.isArray(argsOrOptions)) return spawn(command, argsOrOptions as string[], { ...(maybeOptions ?? {}), shell: true });
  return spawn(command, { ...(argsOrOptions ?? {}), shell: true } as unknown as Parameters<typeof spawn>[1]);
}

function spawnOptions(resolved: ReturnType<typeof resolveMuseBinary>, options: MspHostOptions): SpawnMspConnectionOptions {
  return {
    command: resolved.command,
    args: baseServeArgs(options.providerId ?? 'meta'),
    cwd: options.cwd,
    env: museChildEnv(process.env),
    shutdownTimeoutMs: 15_000,
    ...(resolved.shell ? { spawnFn: shellSpawnFn as SpawnFn } : {}),
  };
}

function assertSchemaVersion(spawned: SpawnedMspConnection): void {
  const schema = (spawned.initializeResult as unknown as { schema?: { version?: unknown } }).schema;
  if (schema?.version !== undefined && schema.version !== 1) {
    throw new Error(`Unsupported MSP schema version ${String(schema.version)}; refusing to start.`);
  }
}

async function closeQuietly(spawned: SpawnedMspConnection): Promise<void> {
  try { await spawned.close(); } catch { /* diagnostics may contain CLI output; swallow */ }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('MSP startup timed out')), timeoutMs);
    }),
  ]).finally(() => { if (timer !== undefined) clearTimeout(timer); });
}
