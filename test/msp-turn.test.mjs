import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runCliTurn } from '../out/msp/turn.js';

function fakeHost(terminal = 'completed') {
  return {
    handler: undefined,
    closed: new Promise(() => {}),
    async command(method) {
      if (method === 'session/start') return { session: { sessionId: 's1' } };
      if (method === 'turn/start') {
        setTimeout(() => {
          this.handler?.({ method: 'item/started', params: { item: { itemId: 'i1', kind: 'agentMessage' } } });
          this.handler?.({ method: 'item/delta', params: { itemId: 'i1', delta: 'hello ' } });
          this.handler?.({ method: 'item/delta', params: { itemId: 'i1', delta: 'world' } });
          this.handler?.({ method: 'turn/completed', params: { terminal, error: { message: 'boom' } } });
        }, 0);
        return { turnId: 't1' };
      }
      return {};
    },
    onNotification(fn) { this.handler = fn; },
    onServerRequest() {},
  };
}

test('cli turn streams agent text and completes', async () => {
  const chunks = [];
  await runCliTurn(fakeHost(), { modelId: 'muse-spark-1.3', prompt: 'hi', onText: (t) => chunks.push(t), isCancelled: () => false });
  assert.equal(chunks.join(''), 'hello world');
});

test('completed item reconciles unstreamed suffix', async () => {
  const host = fakeHost();
  host.command = async (method) => {
    if (method === 'session/start') return { session: { sessionId: 's1' } };
    setTimeout(() => {
      host.handler?.({ method: 'item/started', params: { item: { itemId: 'i1', kind: 'agentMessage' } } });
      host.handler?.({ method: 'item/delta', params: { itemId: 'i1', delta: 'hel' } });
      host.handler?.({ method: 'item/completed', params: { item: { itemId: 'i1', kind: 'agentMessage', text: 'hello' } } });
      host.handler?.({ method: 'turn/completed', params: { terminal: 'completed' } });
    }, 5);
    return { turnId: 't1' };
  };
  const chunks = [];
  await runCliTurn(host, { modelId: 'muse-spark-1.3', prompt: 'hi', onText: (t) => chunks.push(t), isCancelled: () => false });
  assert.equal(chunks.join(''), 'hello');
});

test('cli turn times out instead of hanging', async () => {
  const host = fakeHost();
  host.command = async (method) => (method === 'session/start' ? { session: { sessionId: 's1' } } : { turnId: 't1' });
  await assert.rejects(
    () => runCliTurn(host, { modelId: 'muse-spark-1.3', prompt: 'hi', timeoutMs: 20, onText: () => {}, isCancelled: () => false }),
    /timed out/,
  );
});

test('cli turn failure surfaces error message', async () => {
  await assert.rejects(
    () => runCliTurn(fakeHost('failed'), { modelId: 'muse-spark-1.3', prompt: 'hi', onText: () => {}, isCancelled: () => false }),
    /boom/,
  );
});
