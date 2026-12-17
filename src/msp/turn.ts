import type { MspHost } from './host.js';

export interface CliTurnRequest {
  modelId: string;
  prompt: string;
  providerId?: string;
  reasoningEffort?: string;
  workspaceRoot?: string;
  timeoutMs?: number;
  onText: (text: string) => void;
  onUsage?: (usage: { promptTokens: number; outputTokens: number }) => void;
  isCancelled: () => boolean;
  onCancelReady?: (cancel: () => Promise<void>) => void;
}

interface TurnState {
  done: boolean;
  agentItems: Set<string>;
  streamed: Map<string, string>;
  pending: Map<string, string>;
  settle: (error?: Error) => void;
}

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

// One ephemeral Muse session per Copilot request (Phase 0 decision:
// Copilot gives no stable conversation id, so durable mapping is unsafe).
// Muse's native loop owns tools in this backend; Copilot tool calls are
// not emitted. Approvals and user-input requests fail closed in v1.
export async function runCliTurn(host: MspHost, req: CliTurnRequest): Promise<void> {
  const started = await host.command('session/start', {
    providerId: req.providerId ?? 'meta',
    modelId: req.modelId,
    approvalMode: 'onRequest',
    ...(req.workspaceRoot ? { workspaceRoot: req.workspaceRoot } : {}),
  });
  const sessionId = (started.session as { sessionId?: string } | undefined)?.sessionId;
  if (!sessionId) throw new Error('Muse session/start returned no session id.');

  await new Promise<void>((resolve, reject) => {
    const state: TurnState = {
      done: false,
      agentItems: new Set(),
      streamed: new Map(),
      pending: new Map(),
      settle: (error?: Error) => {
        if (state.done) return;
        state.done = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      },
    };
    const timer = setTimeout(
      () => state.settle(new Error(`Muse turn timed out after ${Math.round((req.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000)}s.`)),
      req.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
    void host.closed.then(() => state.settle(new Error('Muse host closed before the turn completed.')));
    host.onServerRequest(async (r) => {
      state.settle(new Error(`Muse requested "${r.method}", which this backend cannot present yet; turn cancelled.`));
      throw new Error('unsupported in muse-cli backend v1');
    });
    host.onNotification((n) => onNotification(n, state, req));
    void startTurn(host, sessionId, state, req);
  });
}

const MSP_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);

function assertMspEffort(effort?: string): void {
  if (effort !== undefined && !MSP_EFFORTS.has(effort)) {
    throw new Error(`Reasoning effort "${effort}" is not an MSP tier (${[...MSP_EFFORTS].join(', ')}); pick another effort in the model picker.`);
  }
}

function reportUsage(params: Record<string, unknown>, req: CliTurnRequest): void {
  const usage = params.usage as { inputTokens?: number; outputTokens?: number } | undefined;
  if (usage && typeof usage.inputTokens === 'number') {
    req.onUsage?.({ promptTokens: usage.inputTokens, outputTokens: usage.outputTokens ?? 0 });
  }
}

async function startTurn(host: MspHost, sessionId: string, state: TurnState, req: CliTurnRequest): Promise<void> {
  try {
    assertMspEffort(req.reasoningEffort);
    const turn = await host.command('turn/start', {
      sessionId,
      input: [{ type: 'text', text: req.prompt }],
      ...(req.reasoningEffort ? { reasoningEffort: req.reasoningEffort } : {}),
    });
    const turnId = turn.turnId as string | undefined;
    req.onCancelReady?.(async () => {
      await host.command('turn/cancel', { sessionId, ...(turnId ? { turnId } : {}) }).catch(() => undefined);
    });
    if (req.isCancelled()) await host.command('turn/cancel', { sessionId, ...(turnId ? { turnId } : {}) }).catch(() => undefined);
  } catch (error) {
    state.settle(error instanceof Error ? error : new Error('Muse turn failed to start.'));
  }
}

function onNotification(n: { method: string; params?: Record<string, unknown> }, state: TurnState, req: CliTurnRequest): void {
  const params = n.params ?? {};
  if (n.method === 'item/started') onItemStarted(params, state, req);
  else if (n.method === 'item/delta') onItemDelta(params, state, req);
  else if (n.method === 'item/completed') onItemCompleted(params, state, req);
  else if (n.method === 'turn/completed') onTurnCompleted(params, state, req);
}

function itemOf(params: Record<string, unknown>): { itemId?: string; kind?: string; text?: string } | undefined {
  return params.item as { itemId?: string; kind?: string; text?: string } | undefined;
}

function onItemStarted(params: Record<string, unknown>, state: TurnState, req: CliTurnRequest): void {
  const item = itemOf(params);
  if (!item?.itemId || item.kind !== 'agentMessage') return;
  state.agentItems.add(item.itemId);
  const early = state.pending.get(item.itemId);
  if (early) {
    state.pending.delete(item.itemId);
    emit(state, req, item.itemId, early);
  }
}

function onItemDelta(params: Record<string, unknown>, state: TurnState, req: CliTurnRequest): void {
  const field = params.field as string | undefined;
  const itemId = params.itemId as string | undefined;
  const delta = params.delta as string | undefined;
  if (!delta || (field !== undefined && field !== 'text')) return;
  if (itemId && state.agentItems.has(itemId)) emit(state, req, itemId, delta);
  else if (itemId) state.pending.set(itemId, (state.pending.get(itemId) ?? '') + delta);
  else req.onText(delta);
}

function isAgentText(item: { itemId?: string; kind?: string; text?: string } | undefined): item is { itemId: string; kind: string; text: string } {
  return Boolean(item?.itemId && item.kind === 'agentMessage' && typeof item.text === 'string');
}

// Authoritative final text: emit only the suffix not already streamed.
function onItemCompleted(params: Record<string, unknown>, state: TurnState, req: CliTurnRequest): void {
  const item = itemOf(params);
  if (!isAgentText(item)) return;
  const streamed = state.streamed.get(item.itemId) ?? state.pending.get(item.itemId) ?? '';
  if (!item.text.startsWith(streamed)) return;
  const suffix = item.text.slice(streamed.length);
  if (suffix) req.onText(suffix);
  state.streamed.set(item.itemId, item.text);
}

function emit(state: TurnState, req: CliTurnRequest, itemId: string, text: string): void {
  state.streamed.set(itemId, (state.streamed.get(itemId) ?? '') + text);
  req.onText(text);
}

function onTurnCompleted(params: Record<string, unknown>, state: TurnState, req: CliTurnRequest): void {
  reportUsage(params, req);
  if (params.terminal === 'completed' || params.terminal === 'cancelled') state.settle();
  else state.settle(new Error(`Muse turn failed: ${(params.error as { message?: string } | undefined)?.message ?? String(params.terminal ?? 'unknown')}`));
}
