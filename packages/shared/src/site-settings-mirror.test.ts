import { describe, expect, it } from 'vitest';
import { metadataWithSiteSettings } from './site-settings-mirror';

const other = JSON.stringify({
  plan: 'pro',
  notifications: { member_invited: false },
  entitlements: { sites: 3 },
  git: { repo: 'acme/other', webhookSecret: 'other-secret' },
  integrations: { ga4: 'other' },
});
const organization = { plan: 'pro', notifications: { member_invited: false }, entitlements: { sites: 3 } };

describe('metadataWithSiteSettings', () => {
  it('replaces everything another website left, and keeps the organization keys', () => {
    const next = metadataWithSiteSettings(other, { git: { repo: 'acme/own' }, legacy: { note: 'own' }, webhookSecret: 'own-secret' });
    expect(JSON.parse(next)).toEqual({ ...organization, note: 'own', git: { repo: 'acme/own' } });
  });

  it('removes website settings when no website is given or it has no rows', () => {
    expect(JSON.parse(metadataWithSiteSettings(other, null))).toEqual(organization);
    expect(JSON.parse(metadataWithSiteSettings(other, { git: null, legacy: null, webhookSecret: null }))).toEqual(organization);
  });

  it("keeps a stored webhook secret only when it is the website's own", () => {
    const site = { git: { repo: 'acme/own' }, legacy: {} };
    expect(JSON.parse(metadataWithSiteSettings(other, { ...site, webhookSecret: 'other-secret' })).git).toEqual({
      repo: 'acme/own',
      webhookSecret: 'other-secret',
    });
    expect(metadataWithSiteSettings(other, { ...site, webhookSecret: null })).not.toContain('other-secret');
  });

  it("never lets a website's leftovers replace an organization key", () => {
    const next = metadataWithSiteSettings(other, { git: {}, legacy: { plan: 'free', git: { repo: 'x' } }, webhookSecret: null });
    expect(JSON.parse(next)).toEqual({ ...organization, git: {} });
  });

  it.each(['__proto__', 'constructor', 'toString'])('keeps a legacy key named %s', (key) => {
    // Parsed, so that `__proto__` is a real own key, as in stored settings.
    const settings: unknown = JSON.parse(`{"${key}":{"kept":true},"note":"own"}`);
    const next = metadataWithSiteSettings(null, { git: settings, legacy: settings, webhookSecret: null });
    expect(next).toBe(`{"${key}":{"kept":true},"note":"own","git":{"${key}":{"kept":true},"note":"own"}}`);
  });

  it.each([null, '', 'not json', '[]', '"text"'])('starts over from unreadable metadata (%j)', (metadata) => {
    expect(metadataWithSiteSettings(metadata, null)).toBe('{}');
  });
});
