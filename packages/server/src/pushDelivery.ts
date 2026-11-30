import type { FastifyInstance } from 'fastify';
import type { PushStore } from './store';
import { registerAndroidPush, ruStorePushFromEnv, sendAndroidPush } from './androidPush';
import { registerPushApi, type PushApiDeps } from './pushApi';
import { configureWebPush, sendPush, vapidFromEnv } from './push';
import { createPushDispatcher } from './pushDispatch';

/** Both game hosts use the same providers, routes and per-device subscriptions. */
export function configurePushDelivery(store: PushStore, env: NodeJS.ProcessEnv) {
  const vapid = vapidFromEnv(env);
  const android = ruStorePushFromEnv(env);
  if (vapid) configureWebPush(vapid);
  const observe = (vapid || android) ? createPushDispatcher({
    store, send: sendPush, webEnabled: !!vapid,
    ...(android ? { android: { store, send: (sub, payload) => sendAndroidPush(android, sub, payload) } } : {}),
    onError: message => process.stderr.write(message + '\n'),
  }) : undefined;
  return {
    observe, webEnabled: !!vapid,
    register(app: FastifyInstance, identify: PushApiDeps['identify']) {
      registerAndroidPush(app, store, android, identify);
      registerPushApi(app, { store, identify, ...(vapid ? { vapidPublicKey: vapid.publicKey } : {}) });
    },
  };
}
