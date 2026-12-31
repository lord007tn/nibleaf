import { prepareProxyRequest } from '@nibleaf/shared/trusted-proxy';
import { definePlugin } from 'nitro';
import { serverEnv } from '../env.server';

// Run before both Nitro proxy routes and the Start entry.
export default definePlugin((app) => {
  app.hooks.hook('request', (event) => prepareProxyRequest(event.req, serverEnv.TRUSTED_PROXY_ADDRESSES));
});
