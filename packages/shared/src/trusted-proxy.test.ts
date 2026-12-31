import { expect, it, vi } from 'vitest';
import { filterForwardingHeaders, trustedProxyAddresses } from './trusted-proxy';

it.each(['', undefined, '  '])('uses default networks for %s', (value) => {
  const trust = trustedProxyAddresses.parse(value);
  for (const peer of [
    '127.0.0.1',
    '10.0.0.1',
    '172.18.0.2',
    '192.168.1.2',
    '100.64.0.1',
    '169.254.1.2',
    '::1',
    'fd00::2',
    'fe80::1',
    'febf::1',
    '::ffff:10.0.0.1',
    '::ffff:a00:1',
  ])
    expect(trust(peer)).toBe(true);
  for (const peer of ['::', '0.1.2.3', '::ffff:0.1.2.3', 'fec0::1', '198.51.100.1', '::ffff:198.51.100.1', '::ffff:c633:6401', '2001:db8::1'])
    expect(trust(peer)).toBe(false);
});
it('adds individual addresses and networks in both families', () => {
  const trust = trustedProxyAddresses.parse('192.0.2.1, 198.51.100.128/25, 2001:db8::1, 2001:db8:1::/48');
  for (const peer of ['::ffff:192.0.2.1', '198.51.100.128', '::ffff:198.51.100.255', '2001:db8::1', '2001:db8:1:ffff::1', '10.0.0.2'])
    expect(trust(peer)).toBe(true);
  for (const peer of ['192.0.2.2', '198.51.100.127', '2001:db8::2', '2001:db8:2::1']) expect(trust(peer)).toBe(false);
  expect(trustedProxyAddresses.parse('0.0.0.0/0')('192.0.2.2')).toBe(true);
});
it.each(['*', 'example.org', '192.0.2.1/33', '::1/129', '::1/-1', '::1/', '::1/2/3', '::1/2.5', 'fe80::1%eth0', ''])(
  'reports invalid entry "%s"',
  (entry) => {
    expect(() => trustedProxyAddresses.parse(`192.0.2.1,${entry}`)).toThrow(entry || 'empty');
  },
);
it('warns only once and omits addresses', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    const trust = trustedProxyAddresses.parse('');
    const headers = new Headers({ 'x-forwarded-for': '192.0.2.1' });
    filterForwardingHeaders(headers, undefined, trust);
    expect(headers.get('x-forwarded-for')).toBe('192.0.2.1');
    filterForwardingHeaders(new Headers(), '203.0.113.2', trust);
    expect(warn).not.toHaveBeenCalled();
    for (let i = 0; i < 2; i++) filterForwardingHeaders(new Headers(headers), '203.0.113.2', trust);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).toContain('TRUSTED_PROXY_ADDRESSES');
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/192[.]0|203[.]0/);
  } finally {
    warn.mockRestore();
  }
});
