import { expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock('@/env', () => ({
  env: {
    get VITE_SUPPORT_EMAIL() {
      return mocks.value;
    },
  },
}));

import { supportEmail } from './support-email';

const label = 'a'.repeat(63);
const longest = `${'a'.repeat(64)}@${label}.${label}.${'a'.repeat(61)}`; // 254 characters

it.each(['support@example.com', 'help+docs@example.test', 'first.last@mail.example-docs.org', longest])('accepts %s', (value) => {
  mocks.value = value;
  expect(supportEmail()).toBe(value);
});

it.each([
  undefined,
  '',
  '   ',
  'help@example',
  'help@-.example',
  'help@-docs.example',
  'help@docs-.example',
  'help@example..test',
  'help@example.test\nother@example.test',
  `${'a'.repeat(65)}@example.test`,
  `help@${'a'.repeat(64)}.test`,
  `${longest}a`,
  `${'a'.repeat(5000)}@example.test`,
  // The image's build markers, which its startup check refuses to serve.
  ...['app', 'admin', 'api', 'site', 'support'].flatMap((name) => [
    `nibleaf-runtime-${name}.invalid@example.org`,
    `help@Nibleaf-Runtime-${name}.INVALID`,
  ]),
])('ignores %j', (value) => {
  mocks.value = value;
  expect(supportEmail()).toBeUndefined();
});
