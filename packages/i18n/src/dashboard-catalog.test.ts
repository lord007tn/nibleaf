import { readFileSync } from 'node:fs';
import { dashboardMessage } from '@nibleaf/i18n/dashboard-catalog';
import { describe, expect, it } from 'vitest';
import { INTERFACE_LOCALES } from './locales';
import type { MessageFn } from './message-types';
import * as original from './paraglide/messages.js';

describe('dashboard locale generation', () => {
  it('keeps the full namespace available to admin and SSR', () => {
    const source = JSON.parse(readFileSync(new URL('../messages/en.json', import.meta.url), 'utf8'));
    for (const id of Object.keys(source)) {
      if (id === '$schema') continue;
      // biome-ignore lint/performance/noDynamicNamespaceImportAccess: verify every named Paraglide export, including the browser exclusions.
      expect(dashboardMessage(id, 'en'), id).toBe(original[id as keyof typeof original]);
    }
  });

  it.each(INTERFACE_LOCALES)('preserves every dashboard message, placeholder and plural in $code', async ({ code }) => {
    const catalog = (await import(`./generated/dashboard/browser/${code}.ts`)) as Record<string, MessageFn>;
    const source = JSON.parse(readFileSync(new URL(`../messages/${code}.json`, import.meta.url), 'utf8'));
    const ids = Object.keys(source).filter((id) => id !== '$schema' && !/^(admin|marketing|blog|email)[_.]/.test(id));
    expect(Object.keys(catalog).sort()).toEqual(ids.sort());
    const rules = new Intl.PluralRules(code);
    for (const id of ids) {
      // biome-ignore lint/performance/noDynamicNamespaceImportAccess: the differential deliberately compares the complete legacy namespace.
      const message = original[id as keyof typeof original] as MessageFn;
      const value = source[id];
      // Fill every declared placeholder with a conspicuous synthetic value.
      const text = JSON.stringify(value);
      const variables = Object.fromEntries([...text.matchAll(/\{(\w+)\}/g)].map((match) => [match[1], 'fixture']));
      for (const count of [0, 1, 2, 3, 11, 100]) {
        const inputs = { ...variables, count: String(count), form: rules.select(count) };
        expect(catalog[id]?.(inputs), `${code}:${id}:${count}`).toBe(message(inputs, { locale: code }));
      }
    }
  });
});
