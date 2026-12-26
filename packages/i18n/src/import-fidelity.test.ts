import { describe, expect, it } from 'vitest';
import { INTERFACE_LOCALES } from './locales';
import { translateFn } from './translate';

describe('import preview messages', () => {
  it.each(INTERFACE_LOCALES)('keeps every value in $code', ({ code }) => {
    const values = {
      'settings.import.rehearsal.counts': { added: 'v1', changed: 'v2', same: 'v3', language: 'v4' },
      'settings.import.rehearsal.countsFirst': { added: 'v1', language: 'v2' },
      'settings.import.rehearsal.editedOn': { date: 'v1' },
      'settings.import.rehearsal.comments': { count: 'v1' },
      'settings.import.rehearsal.overLimit': { limit: 'v1' },
      'settings.import.rehearsal.cut': { shown: 'v1', total: 'v2' },
      'settings.import.rehearsal.source': { repo: 'v1', commit: 'v2', date: 'v3' },
    } as const;
    for (const [key, variables] of Object.entries(values)) {
      const text = translateFn(key as keyof typeof values, variables, code);
      for (const value of Object.values(variables)) expect(text, key).toContain(value);
      expect(text, key).not.toMatch(/[{}]/);
    }
  });
});

describe('import fidelity report messages', () => {
  it.each(INTERFACE_LOCALES)('formats the source page and unresolved reference in $code', ({ code }) => {
    for (const key of ['settings.import.unmappedEmbed', 'settings.import.unresolvedLink'] as const) {
      const text = translateFn(key, { page: 'guides/tour', reference: 'https://help.example.test/missing#start' }, code);
      expect(text).toContain('guides/tour');
      expect(text).toContain('https://help.example.test/missing#start');
      expect(text).not.toMatch(/\{(?:page|reference)\}|\?{2,}/);
    }
    expect(translateFn('settings.import.sourceUrl', undefined, code)).not.toMatch(/\?{2,}/);
  });
});
