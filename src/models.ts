import type * as vscode from 'vscode';
import type { ApiModel, MuseMeta } from './meta.js';

interface EffortSchema {
  properties: { reasoningEffort: { enum: string[]; default: string } & Record<string, unknown> };
}

export type MuseModel = vscode.LanguageModelChatInformation & {
  readonly isBYOK: true;
  readonly maxContextWindowTokens: number;
  readonly configurationSchema?: EffortSchema;
};

type UsableMeta = MuseMeta & { limit: { context: number; output: number } };

// Fork (David): Contributor mode OFF. Contributor-lane models (ids containing
// "contributor", e.g. muse-spark-1.3-contributor) let Meta train on your
// prompts, code and responses in exchange for cheaper/extra usage. This fork
// never registers them in the Copilot picker, so they cannot be selected.
export function isContributorModel(id: string): boolean {
  return id.toLowerCase().includes('contributor');
}

export function toMuseModels(models: ApiModel[]): MuseModel[] {
  return models.filter((m) => !isContributorModel(m.id)).flatMap(toMuseModel);
}

export interface MspCatalogRow {
  modelId?: string;
  displayLabel?: string;
  contextLimit?: number | null;
  outputLimit?: number | null;
  defaultReasoningEffort?: string;
  variants?: string[] | unknown;
  reasoningEffortVariants?: Array<{ tier: string }>;
}

// Map an MSP `model/list` row (CLI backend) into the Copilot model shape.
export function toMuseModelsFromCatalog(rows: MspCatalogRow[]): MuseModel[] {
  return rows.filter((r) => !isContributorModel(r.modelId ?? '')).flatMap(toCatalogModel);
}

function toCatalogModel(row: MspCatalogRow): MuseModel[] {
  const id = row.modelId;
  const context = row.contextLimit ?? 0;
  const output = row.outputLimit ?? 0;
  if (!id || context <= 0 || output <= 0) return [];
  const efforts = catalogEfforts(row);
  return [
    {
      id,
      name: row.displayLabel || titleCase(id),
      family: id.split('-').slice(0, 2).join('-'),
      version: id,
      ...tokenLimits(context, output),
      // CLI backend v1 bridges neither Copilot tool calls nor images, and the
      // MSP catalog carries no modality data: claim neither capability.
      capabilities: { toolCalling: false, imageInput: false },
      isBYOK: true,
      configurationSchema: catalogEffortSchema(efforts, row.defaultReasoningEffort),
    },
  ];
}

function catalogEfforts(row: MspCatalogRow): string[] {
  if (Array.isArray(row.variants)) return row.variants.filter((v): v is string => typeof v === 'string');
  return (row.reasoningEffortVariants ?? []).map((v) => v.tier).filter(Boolean);
}

function catalogEffortSchema(efforts: string[], liveDefault?: string): EffortSchema | undefined {
  if (efforts.length === 0) return undefined;
  const hasDefault = liveDefault !== undefined && efforts.includes(liveDefault);
  return {
    properties: {
      reasoningEffort: {
        type: 'string',
        title: 'Reasoning Effort',
        enum: hasDefault ? efforts : ['auto', ...efforts],
        enumItemLabels: hasDefault ? efforts.map(titleCase) : ['Auto', ...efforts.map(titleCase)],
        default: hasDefault ? (liveDefault as string) : 'auto',
        group: 'navigation',
      },
    },
  };
}

function toMuseModel({ id, metadata }: ApiModel): MuseModel[] {
  const meta = metadata?.['muse-code'];
  if (!isUsable(meta)) return [];
  return [
    {
      id,
      name: titleCase(id),
      family: id.split('-').slice(0, 2).join('-'),
      version: id,
      ...tokenLimits(meta.limit.context, meta.limit.output),
      capabilities: { toolCalling: true, imageInput: meta.modalities?.input?.includes('image') === true },
      isBYOK: true,
      configurationSchema: effortSchema(meta),
    },
  ];
}

function isUsable(meta: MuseMeta | undefined): meta is UsableMeta {
  return Boolean(meta?.limit?.context && meta.limit.output && !meta.is_hidden && meta.tool_call !== false);
}

// Copilot's own BYOK convention: the prompt budget is the window minus the output reservation.
function tokenLimits(context: number, output: number) {
  const maxOutputTokens = Math.min(output, context);
  return { maxContextWindowTokens: context, maxOutputTokens, maxInputTokens: Math.max(0, context - maxOutputTokens) };
}

// Reasoning effort as an in-picker option, built only from the model's own live variants.
// Without a live default, 'auto' sends nothing and lets the API decide.
function effortSchema(meta: MuseMeta): EffortSchema | undefined {
  const variants = Object.entries(meta.variants ?? {});
  if (variants.length === 0) return undefined;
  const efforts = variants.map(([name, variant]) => variant.reasoningEffort ?? name);
  const labels = variants.map(([name]) => titleCase(name));
  const liveDefault = efforts.find((effort) => effort === meta.options?.reasoningEffort);
  return {
    properties: {
      reasoningEffort: {
        type: 'string',
        title: 'Reasoning Effort',
        enum: liveDefault ? efforts : ['auto', ...efforts],
        enumItemLabels: liveDefault ? labels : ['Auto', ...labels],
        default: liveDefault ?? 'auto',
        group: 'navigation',
      },
    },
  };
}

function titleCase(id: string): string {
  return id
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}
