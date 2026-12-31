import { filterForwardingHeaders } from '@nibleaf/shared/trusted-proxy';
import { definePlugin } from 'nitro';
import { serverEnv } from '../env.server';

type Incoming = { headers: Headers; runtime?: { node?: { req: { socket: { remoteAddress?: string } } } } };

export function prepareProxyRequest(request: Incoming) {
  const peer = filterForwardingHeaders(request.headers, request.runtime?.node?.req.socket.remoteAddress, serverEnv.TRUSTED_PROXY_ADDRESSES);
  if (peer) request.headers.set('x-forwarded-for', peer);
}

// Nitro handles /api before the Start entry. Both paths read these headers.
export default definePlugin((app) => {
  app.hooks.hook('request', (event) => prepareProxyRequest(event.req));
});
