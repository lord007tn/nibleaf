import { BlockList, isIP } from 'node:net';
import { normalizeIp } from '@nibleaf/shared/client-ip';
import { z } from 'zod';

export const trustedProxyAddresses = z
  .string()
  .trim()
  .default('')
  .transform((value, ctx) => {
    const proxies = new BlockList();
    proxies.addAddress('::1', 'ipv6');
    proxies.addSubnet('fc00::', 7, 'ipv6');
    proxies.addSubnet('fe80::', 10, 'ipv6');
    proxies.addSubnet('127.0.0.0', 8);
    proxies.addSubnet('10.0.0.0', 8);
    proxies.addSubnet('172.16.0.0', 12);
    proxies.addSubnet('192.168.0.0', 16);
    proxies.addSubnet('169.254.0.0', 16);
    proxies.addSubnet('100.64.0.0', 10);
    for (const raw of value ? value.split(',') : []) {
      const entry = raw.trim();
      const [address = '', prefix, ...rest] = entry.split('/');
      const version = isIP(address);
      if (
        !version ||
        address.includes('%') ||
        rest.length ||
        (prefix !== undefined && (!/^\d+$/.test(prefix) || Number(prefix) > (version === 4 ? 32 : 128)))
      ) {
        ctx.addIssue({ code: 'custom', message: `Invalid trusted proxy address "${entry || '(empty)'}"` });
        return z.NEVER;
      }
      const family = version === 4 ? 'ipv4' : 'ipv6';
      if (prefix === undefined) proxies.addAddress(address, family);
      else proxies.addSubnet(address, Number(prefix), family);
    }
    return (peer: string) => {
      const ip = normalizeIp(peer);
      return proxies.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');
    };
  });

let warned = false;
const names = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto'];

// Undefined denotes a Fetch request without a socket. Null denotes an
// existing socket whose remote address is unavailable.
export function filterForwardingHeaders(
  headers: Pick<Headers, 'has' | 'delete' | 'set'>,
  peer: string | null | undefined,
  trusted: (peer: string) => boolean,
) {
  if (peer === undefined || (peer && trusted(peer))) return;
  if (!warned && names.some((name) => headers.has(name))) {
    warned = true;
    console.warn(
      'Ignored a forwarding header because the connection is not from a trusted proxy. If this is your proxy, add it to TRUSTED_PROXY_ADDRESSES.',
    );
  }
  for (const name of names) headers.delete(name);
  // The HTTP proxy omits any fields named by Connection.
  headers.delete('connection');
  if (peer) headers.set('x-forwarded-for', peer);
}

export function prepareProxyRequest(
  request: { headers: Headers; runtime?: { node?: { req: { socket?: { remoteAddress?: string } } } } },
  trusted: (peer: string) => boolean,
) {
  const socket = request.runtime?.node?.req.socket;
  filterForwardingHeaders(request.headers, socket ? (socket.remoteAddress ?? null) : undefined, trusted);
}
