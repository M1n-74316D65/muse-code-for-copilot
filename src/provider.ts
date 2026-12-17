import * as vscode from 'vscode';
import type { Auth } from './auth.js';
import { currentBackend, currentMusePath } from './config.js';
import { appendToolCall, toOpenAIMessages, toOpenAITool, toToolCallParts, type PendingCall } from './convert.js';
import { fetchModels, HttpError, streamChat, type ChatChunk } from './meta.js';
import { isContributorModel, toMuseModels, toMuseModelsFromCatalog, type MuseModel, type MspCatalogRow } from './models.js';
import { MspHost } from './msp/host.js';
import { runCliTurn } from './msp/turn.js';

const CHARS_PER_TOKEN_KEY = 'museCode.charsPerToken';

function modelsKey(): string {
  return currentBackend() === 'muse-cli' ? 'museCode.models.cli' : 'museCode.models';
}

type Options = vscode.ProvideLanguageModelChatResponseOptions & {
  readonly modelConfiguration?: { readonly reasoningEffort?: string };
  readonly configuration?: { readonly reasoningEffort?: string };
};

type Usage = NonNullable<ChatChunk['usage']>;

interface Turn {
  model: MuseModel;
  chars: number;
  calls: Map<number, PendingCall>;
  progress: vscode.Progress<vscode.LanguageModelResponsePart>;
}

export class MuseChatProvider implements vscode.LanguageModelChatProvider<MuseModel> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeLanguageModelChatInformation = this.changed.event;
  private models: MuseModel[];
  private charsPerToken: number;
  private cliRefreshInFlight?: Promise<void>;
  private cliTurnQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly state: vscode.Memento,
    private readonly auth: Auth,
    private readonly log: vscode.LogOutputChannel,
  ) {
    // Fork: never re-expose a contributor model cached by the original extension.
    this.models = state.get<MuseModel[]>(modelsKey(), []).filter((m) => !isContributorModel(m.id));
    this.charsPerToken = state.get(CHARS_PER_TOKEN_KEY, 4);
  }

  async provideLanguageModelChatInformation(options: vscode.PrepareLanguageModelChatModelOptions): Promise<MuseModel[]> {
    if (currentBackend() === 'muse-cli') {
      if (this.models.length === 0) void this.refresh();
      return this.models;
    }
    if (await this.auth.getSession()) return this.models;
    if (!options.silent) void this.auth.signIn();
    return [];
  }

  async provideLanguageModelChatResponse(
    model: MuseModel,
    messages: readonly vscode.LanguageModelChatRequestMessage[],
    options: Options,
    progress: vscode.Progress<vscode.LanguageModelResponsePart>,
    token: vscode.CancellationToken,
  ): Promise<void> {
    if (currentBackend() === 'muse-cli') return this.provideCliResponse(model, messages, options, progress, token);
    const session = await this.auth.getSession();
    if (!session) throw new Error('Not signed in. Run "Muse Code: Sign In".');
    // Fork (David): Contributor mode OFF — refuse contributor-lane models even
    // if one slips into the cached model list from the original extension.
    if (isContributorModel(model.id)) {
      throw new Error(`"${model.id}" is a Contributor model: Meta may train on your content. This fork has Contributor mode off; pick a standard Muse model.`);
    }
    const request = buildRequest(model, messages, options);
    const turn: Turn = { model, chars: payloadChars(request), calls: new Map(), progress };
    const abort = new AbortController();
    const cancel = token.onCancellationRequested(() => abort.abort());
    try {
      for await (const chunk of streamChat(session.apiKey, request, abort.signal)) this.onChunk(chunk, turn);
      for (const part of toToolCallParts(turn.calls)) progress.report(part);
    } catch (error) {
      if (!token.isCancellationRequested) throw await this.signOutIfExpired(error);
    } finally {
      cancel.dispose();
    }
  }

  // Copilot calls this for every key and string of every tool schema, so round instead of ceil.
  async provideTokenCount(_model: MuseModel, text: string | vscode.LanguageModelChatRequestMessage): Promise<number> {
    const chars = typeof text === 'string' ? text.length : payloadChars(toOpenAIMessages(text));
    return Math.max(1, Math.round(chars / this.charsPerToken));
  }

  async refresh(): Promise<void> {
    if (currentBackend() === 'muse-cli') return this.refreshCli();
    const session = await this.auth.getSession();
    if (!session) return;
    try {
      this.setModels(toMuseModels(await fetchModels(session.apiKey)));
    } catch (error) {
      this.log.warn(`Model refresh failed: ${await this.signOutIfExpired(error)}`);
    }
  }

  // Deduped: picker calls and the 30-min timer must not spawn parallel hosts.
  private refreshCli(): Promise<void> {
    this.cliRefreshInFlight ??= this.doRefreshCli().finally(() => { this.cliRefreshInFlight = undefined; });
    return this.cliRefreshInFlight;
  }

  private async doRefreshCli(): Promise<void> {
    let host: MspHost | undefined;
    try {
      host = await MspHost.start({ museBin: currentMusePath() });
      if (host.schemaFingerprint) this.log.info(`MSP schema fingerprint: ${host.schemaFingerprint}`);
      const result = await host.request('model/list', {});
      this.setModels(toMuseModelsFromCatalog((result.models ?? []) as MspCatalogRow[]));
      this.log.info('Muse catalog refreshed via muse-cli backend (requested contributor lane: off).');
    } catch (error) {
      this.log.warn(`CLI model refresh failed: ${(error as Error).message}`);
    } finally {
      await host?.close();
    }
  }

  private async provideCliResponse(
    model: MuseModel,
    messages: readonly vscode.LanguageModelChatRequestMessage[],
    options: Options,
    progress: vscode.Progress<vscode.LanguageModelResponsePart>,
    token: vscode.CancellationToken,
  ): Promise<void> {
    if (isContributorModel(model.id)) {
      throw new Error(`"${model.id}" is a Contributor model. This fork has Contributor mode off; pick a standard Muse model.`);
    }
    // Serialized: two Copilot chats must not run two Muse writers at once.
    const previous = this.cliTurnQueue;
    let release!: () => void;
    this.cliTurnQueue = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      if (token.isCancellationRequested) return;
      return await this.doCliResponse(model, messages, options, progress, token);
    } finally {
      release();
    }
  }

  private async doCliResponse(
    model: MuseModel,
    messages: readonly vscode.LanguageModelChatRequestMessage[],
    options: Options,
    progress: vscode.Progress<vscode.LanguageModelResponsePart>,
    token: vscode.CancellationToken,
  ): Promise<void> {
    const host = await MspHost.start({ museBin: currentMusePath(), cwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath });
    let cancelTurn: (() => Promise<void>) | undefined;
    const cancel = token.onCancellationRequested(() => void cancelTurn?.());
    try {
      await runCliTurn(host, {
        modelId: model.id,
        prompt: cliPrompt(messages),
        reasoningEffort: reasoningEffort(model, options),
        workspaceRoot: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
        onText: (text) => progress.report(new vscode.LanguageModelTextPart(text)),
        onUsage: (usage) => {
          progress.report(vscode.LanguageModelDataPart.json(
            { prompt_tokens: usage.promptTokens, completion_tokens: usage.outputTokens },
            'usage',
          ));
          this.log.info(`${model.id}: ${usage.promptTokens} prompt, ${usage.outputTokens} completion (muse-cli)`);
        },
        isCancelled: () => token.isCancellationRequested,
        onCancelReady: (fn) => { cancelTurn = fn; },
      });
    } finally {
      cancel.dispose();
      await host.close();
    }
  }

  sessionChanged(): void {
    this.changed.fire();
    void this.refresh();
  }

  // Unchanged catalogs keep the same objects, so open picker menus stay put.
  private setModels(models: MuseModel[]): void {
    if (JSON.stringify(models) === JSON.stringify(this.models)) return;
    this.models = models;
    void this.state.update(modelsKey(), models);
    this.changed.fire();
  }

  private onChunk(chunk: ChatChunk, turn: Turn): void {
    const delta = firstDelta(chunk);
    if (delta.content) turn.progress.report(new vscode.LanguageModelTextPart(delta.content));
    for (const call of delta.tool_calls ?? []) appendToolCall(turn.calls, call);
    if (chunk.usage) this.recordUsage(chunk.usage, turn);
  }

  private recordUsage(usage: Usage, turn: Turn): void {
    // Copilot reads this data part to drive its context window indicator.
    turn.progress.report(vscode.LanguageModelDataPart.json(usage, 'usage'));
    const ratio = Math.min(12, Math.max(1, turn.chars / Math.max(1, usage.prompt_tokens)));
    this.charsPerToken = this.charsPerToken * 0.7 + ratio * 0.3;
    void this.state.update(CHARS_PER_TOKEN_KEY, this.charsPerToken);
    const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
    this.log.info(`${turn.model.id}: ${usage.prompt_tokens} prompt (${cached} cached), ${usage.completion_tokens} completion`);
  }

  private async signOutIfExpired(error: unknown): Promise<unknown> {
    if (!(error instanceof HttpError) || error.status !== 401) return error;
    await this.auth.signOut();
    return new Error('Muse Code sign-in expired. Run "Muse Code: Sign In".');
  }
}

// The picked effort if the model still offers it live, else its default; 'auto' sends nothing.
function reasoningEffort(model: MuseModel, options: Options): string | undefined {
  const schema = model.configurationSchema?.properties.reasoningEffort;
  if (!schema) return undefined;
  const configured = configuredEffort(options);
  const value = configured !== undefined && schema.enum.includes(configured) ? configured : schema.default;
  return value === 'auto' ? undefined : value;
}

function configuredEffort(options: Options): string | undefined {
  return options.modelConfiguration?.reasoningEffort ?? options.configuration?.reasoningEffort;
}

// CLI backend v1: flatten the Copilot transcript into one text prompt for an
// ephemeral Muse session. Images and Copilot tool results are not bridged.
function cliPrompt(messages: readonly vscode.LanguageModelChatRequestMessage[]): string {
  return messages
    .flatMap(toOpenAIMessages)
    .map((m) => `${m.role}: ${cliText(m.content)}`)
    .join('\n\n');
}

function cliText(content: string | null | Array<{ type: string; text?: string }>): string {
  if (typeof content === 'string') return content;
  if (!content) return '';
  return content.filter((p) => p.type === 'text').map((p) => p.text ?? '').join('\n');
}

function buildRequest(model: MuseModel, messages: readonly vscode.LanguageModelChatRequestMessage[], options: Options) {
  const tools = (options.tools ?? []).map(toOpenAITool);
  return {
    model: model.id,
    messages: messages.flatMap(toOpenAIMessages),
    stream: true,
    stream_options: { include_usage: true },
    prompt_cache_key: `muse-code-copilot:${model.id}`,
    reasoning_effort: reasoningEffort(model, options),
    // Meta rejects any tool_choice other than "auto".
    ...(tools.length > 0 ? { tools, tool_choice: 'auto' } : {}),
  };
}

// Everything Meta tokenizes (messages and tools), minus image data, which is billed as image tokens.
function payloadChars(value: unknown): number {
  return JSON.stringify(value, (key, item: unknown) => (key === 'image_url' ? '' : item)).length;
}

function firstDelta(chunk: ChatChunk): NonNullable<NonNullable<ChatChunk['choices']>[number]['delta']> {
  return chunk.choices?.[0]?.delta ?? {};
}
