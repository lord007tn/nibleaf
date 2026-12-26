import { describe, expect, it } from 'vitest';
import { HELP_PANEL_MAX_ORIGINS, helpPanelOrigins, parseHelpPanelOrigin } from './help-panel';

describe('parseHelpPanelOrigin', () => {
  it.each([
    ['https://app.example.com', 'https://app.example.com'],
    ['  https://App.Example.com/  ', 'https://app.example.com'],
    ['https://app.example.com:443', 'https://app.example.com'],
    ['https://app.example.com:8443', 'https://app.example.com:8443'],
    ['http://localhost:3000', 'http://localhost:3000'],
    ['http://127.0.0.1:5173', 'http://127.0.0.1:5173'],
    ['https://münchen.example', 'https://xn--mnchen-3ya.example'],
  ])('reads %j as %s', (value, origin) => {
    expect(parseHelpPanelOrigin(value)).toBe(origin);
  });

  it.each([
    '',
    '*',
    'https://*',
    'https://*.example.com',
    // `URL` decodes this one to a wildcard host.
    'https://%2a.example.com',
    'app.example.com',
    '//app.example.com',
    'http://app.example.com',
    'http://localhost.example.com',
    'ftp://app.example.com',
    'javascript:alert(1)',
    'data:text/html,x',
    'null',
    'https://user:secret@app.example.com',
    'https://app.example.com/path',
    'https://app.example.com?x=1',
    'https://app.example.com#x',
    'https://app.example.com\\evil.example',
    "https://app.example.com; script-src 'unsafe-inline'",
    'https://app.example.com;script-src',
    'https://app.example.com,https://evil.example',
    'https://app.example.com https://evil.example',
    'https://app.example.com\nx-injected: 1',
    'https://app.example.com\thttps://evil.example',
    "https://app.example.com'",
    'https://app.example.com:99999',
    'https://[::1]',
  ])('refuses %j', (value) => {
    expect(parseHelpPanelOrigin(value)).toBeNull();
  });
});

describe('helpPanelOrigins', () => {
  it('keeps valid, distinct origins and drops the rest', () => {
    expect(helpPanelOrigins(['https://a.example', 'https://A.example/', 'https://*.b.example', 7, null, 'https://c.example'])).toEqual([
      'https://a.example',
      'https://c.example',
    ]);
  });

  it.each([undefined, null, 'https://a.example', { 0: 'https://a.example' }])('reads %j as no websites', (value) => {
    expect(helpPanelOrigins(value)).toEqual([]);
  });

  it('stops at the most a site can list', () => {
    expect(helpPanelOrigins(Array.from({ length: 50 }, (_, index) => `https://a${index}.example`))).toHaveLength(HELP_PANEL_MAX_ORIGINS);
  });
});
