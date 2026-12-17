import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toMuseModelsFromCatalog } from '../out/models.js';

test('catalog mapping keeps limits and effort schema', () => {
  const models = toMuseModelsFromCatalog([
    { modelId: 'muse-spark-1.3', displayLabel: 'Muse Spark 1.3', contextLimit: 1000, outputLimit: 100, reasoningEffortVariants: [{ tier: 'low' }, { tier: 'high' }] },
  ]);
  assert.equal(models.length, 1);
  assert.equal(models[0].maxContextWindowTokens, 1000);
  assert.equal(models[0].maxInputTokens, 900);
  assert.deepEqual(models[0].configurationSchema.properties.reasoningEffort.enum, ['auto', 'low', 'high']);
  assert.equal(models[0].capabilities.toolCalling, false);
});

test('catalog mapping drops unusable and contributor rows', () => {
  const models = toMuseModelsFromCatalog([
    { modelId: 'muse-spark-1.3-contributor', contextLimit: 1000, outputLimit: 100 },
    { modelId: 'muse-spark-1.2', contextLimit: 0, outputLimit: 100 },
    { modelId: '', contextLimit: 1000, outputLimit: 100 },
  ]);
  assert.deepEqual(models, []);
});
