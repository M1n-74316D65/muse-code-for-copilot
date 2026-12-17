import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertContributorFlagSupported, baseServeArgs, contributorServeArgs, museChildEnv } from '../out/contributor.js';

test('serve args always pin contributor off', () => {
  assert.deepEqual(contributorServeArgs(), ['--contributor-mode', 'off']);
  assert.deepEqual(baseServeArgs('meta'), ['serve', '--provider', 'meta', '--contributor-mode', 'off']);
});

test('flag present passes', async () => {
  await assertContributorFlagSupported('muse-ok', () => ({ stdout: 'Usage: --contributor-mode <on|off>' }));
});

test('flag absent fails closed', async () => {
  await assert.rejects(() => assertContributorFlagSupported('muse-noflag', () => ({ stdout: 'Usage: serve' })), /does not advertise/);
});

test('help failure fails closed', async () => {
  await assert.rejects(
    () => assertContributorFlagSupported('muse-broken', () => { throw new Error('boom'); }),
    /Cannot confirm/,
  );
});

test('child env strips billing-lane keys and preserves the rest', () => {
  const env = museChildEnv({ PATH: '/bin', HOME: '/home/u', META_API_KEY: 'secret', MUSE_CONTRIBUTOR_MODE: 'on', meta_api_key: 'x' });
  assert.equal(env.PATH, '/bin');
  assert.equal(env.HOME, '/home/u');
  assert.equal(env.META_API_KEY, undefined);
  assert.equal(env.MUSE_CONTRIBUTOR_MODE, undefined);
  assert.equal(env.meta_api_key, undefined);
  assert.equal(env.MUSE_NO_AUTO_UPDATE, '1');
});
