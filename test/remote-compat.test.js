import test from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import { TurnNotifierActions } from '../lib/remote.js';
import { TYPERT } from '../lib/typert.host.js';
import { ActionRouter } from '../lib/action-router.js';

test('generated Typert methods route a notification through the registered Cordis service', async (t) => {
  const router = new ActionRouter({ registry: {
    deploymentId: 'deployment', instanceId: 'instance',
    resolve: () => ({ ok: true, record: {
      route: { sessionId: 'origin' }, expiresAt: Date.now() + 60_000,
    } }),
  } });
  const ctx = new Context();
  const fiber = ctx.plugin(TurnNotifierActions, { router });
  t.after(() => fiber.dispose());
  await new Promise(setImmediate);
  const service = ctx.get('turnNotifierActions');
  assert.equal(service.typertRemote.namespace, 'turnNotifier');
  const signal = new AbortController().signal;
  const call = (method, request) => {
    const descriptor = TYPERT.invocations.find((item) => item.method === method);
    return descriptor.invoke({ turnNotifier: service }, { request }, signal);
  };
  assert.equal((await call('ping')).pong, true);
  const client = { clientId: 'tab', generation: 1, sessionId: 'other', focused: true };
  assert.equal((await call('registerClient', { ...client, capabilities: ['open'] })).stale, false);
  router.enqueue({ notificationId: 'notification', kind: 'open' });
  const action = await call('claimAction', client);
  assert.equal(action.sessionId, 'origin');
  const result = await call('completeAction', {
    clientId: client.clientId, generation: 1, actionId: action.actionId, status: 'opened', errorCode: '',
  });
  assert.equal(result.accepted, true);
  assert.equal(await call('claimAction', client), null);
});
