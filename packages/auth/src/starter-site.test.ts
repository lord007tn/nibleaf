import { expect, it } from 'vitest';
import { starterSite } from './starter-site';

it('uses localized product docs and the native language label at signup', () => {
  expect(starterSite('ar-SA')).toMatchObject({ name: 'توثيق المنتج', language: { label: 'العربية', direction: 'RTL', code: 'ar' } });
  expect(starterSite('zh-CN').language.code).toBe('zh');
  expect(starterSite('unknown')).toMatchObject({ name: 'Documentation', language: { direction: 'LTR', code: 'en' } });
});
