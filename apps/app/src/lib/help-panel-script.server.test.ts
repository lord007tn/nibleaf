import { gzipSync } from 'node:zlib';
import { INTERFACE_LOCALES } from '@nibleaf/i18n/locales';
import { expect, it } from 'vitest';
import { helpPanelScript } from './help-panel-script.server';

it('stays small, every language included', () => {
  expect(gzipSync(helpPanelScript({ base: 'https://docs.example.com' })).length).toBeLessThan(5 * 1024);
});

it('is one plain script that runs nothing it is given', () => {
  const script = helpPanelScript();
  expect(() => new Function(script)).not.toThrow();
  expect(script).not.toMatch(
    /\beval\b|new Function|innerHTML|outerHTML|insertAdjacentHTML|document\.write|\bimport\b|\bfetch\(|XMLHttpRequest|\bcookie\b|localStorage/,
  );
  // Never a message to an unnamed receiver.
  expect(script).not.toContain('postMessage(');
});

it('speaks every interface language', () => {
  const config = /const CONFIG = (\{.*\});/.exec(helpPanelScript())?.[1] ?? '';
  const { text } = JSON.parse(config) as { text: Record<string, { help: string; rtl?: boolean }> };
  expect(Object.keys(text)).toEqual(INTERFACE_LOCALES.map(({ code }) => code));
  expect(text.ar?.rtl).toBe(true);
  expect(text.en?.rtl).toBeUndefined();
});

it('can’t be ended or broken by its configuration', () => {
  const script = helpPanelScript({ base: 'https://x.test/</script>\u2028$&' });
  expect(script).not.toContain('</script>');
  expect(script).not.toContain('\u2028');
  expect(() => new Function(script)).not.toThrow();
});
