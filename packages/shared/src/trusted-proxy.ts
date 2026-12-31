import { BlockList, isIP, SocketAddress } from 'node:net';
import { isPrivateIp, normalizeIp } from '@nibleaf/shared/client-ip';
import { z } from 'zod';

export const trustedProxyAddresses = z
  .string()
  .trim()
  .default('')
  .transform((value, ctx) => {
    const extra = new BlockList();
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
      if (prefix === undefined) extra.addAddress(address, family);
      else extra.addSubnet(address, Number(prefix), family);
    }
    return (peer: string) => {
      const ip = normalizeIp(peer);
      if (isIP(ip) === 6) {
        const canonical = new SocketAddress({ address: ip, family: 'ipv6' }).address;
        return isPrivateIp(canonical) || extra.check(canonical, 'ipv6');
      }
      return isPrivateIp(ip) || extra.check(ip, 'ipv4');
    };
  });

let warned = false;
const names = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto'];

// Runtimes without a socket address retain the supplied forwarding headers.
export function filterForwardingHeaders(
  headers: Pick<Headers, 'has' | 'delete'>,
  peer: string | null | undefined,
  trusted: (peer: string) => boolean,
) {
  if (!peer || trusted(peer)) return;
  if (!warned && names.some((name) => headers.has(name))) {
    warned = true;
    console.warn(
      'Ignored a forwarding header because the connection is not from a trusted proxy. If this is your proxy, add it to TRUSTED_PROXY_ADDRESSES.',
    );
  }
  for (const name of names) headers.delete(name);
  return peer;
}
