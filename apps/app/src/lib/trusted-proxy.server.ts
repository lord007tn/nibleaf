import { prepareProxyRequest } from '@nibleaf/shared/trusted-proxy';
import { definePlugin } from 'nitro';
import { serverEnv } from '../env.server';

// Run before both Nitro proxy routes and the Start entry.
export default definePlugin((app) => {
  app.hooks.hook('request', (event) => prepareProxyRequest(event.req, serverEnv.TRUSTED_PROXY_ADDRESSES));
  // The API can roll out separately. Identify the frontend that proxied this response.
  app.hooks.hook('response', (response, event) => {
    if (new URL(event.req.url).pathname.startsWith('/api/')) {
      response.headers.set('x-nibleaf-app-revision', process.env.NIBLEAF_REVISION ?? 'development');
    }
  });
});
