import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { frameGuardRules } from './security-route-rules';

const directory = mkdtempSync(join(tmpdir(), 'frame-guard-'));
afterEach(() => rmSync(directory, { recursive: true, force: true }));

it('covers each public file and folder, and the paths Nitro answers itself, but never every path', () => {
  mkdirSync(join(directory, 'brand'));
  writeFileSync(join(directory, 'favicon.ico'), '');
  const rules = frameGuardRules(directory, ['/api/**']);
  expect(Object.keys(rules).sort()).toEqual(['/api/**', '/brand/**', '/favicon.ico']);
  for (const rule of Object.values(rules)) expect(rule.headers).toEqual({ 'X-Frame-Options': 'SAMEORIGIN' });
  expect(rules).not.toHaveProperty('/**');
});
