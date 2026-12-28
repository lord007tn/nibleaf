import { expect, it } from 'vitest';
import { arabicCount } from './arabic-count';
import { arabicReadingTime } from './arabic-reading-time';

it.each([
  [1, 'دقيقة واحدة'],
  [2, 'دقيقتان'],
  [3, '3 دقائق'],
  [10, '10 دقائق'],
  [11, '11 دقيقة'],
  [99, '99 دقيقة'],
  [100, '100 دقيقة'],
  [102, '102 دقيقة'],
  [103, '103 دقائق'],
  [110, '110 دقائق'],
  [111, '111 دقيقة'],
  [203, '203 دقائق'],
  [1005, '1,005 دقائق'],
])('counts %i minutes of reading', (minutes, phrase) => {
  expect(arabicReadingTime(minutes)).toBe(`مدة القراءة: ${phrase}`);
});

it('counts stars by the same rule', () => {
  const stars = { one: 'نجمة واحدة', two: 'نجمتان', few: 'نجوم', many: 'نجمة' };
  expect([1, 2, 7, 42, 104].map((count) => arabicCount(count, stars))).toEqual(['نجمة واحدة', 'نجمتان', '7 نجوم', '42 نجمة', '104 نجوم']);
});
