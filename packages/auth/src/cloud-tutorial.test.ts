import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('names the Websites menu and the sample pages readers actually open', () => {
  const tutorial = (prefix: string) => readFileSync(new URL(`../../../docs/${prefix}getting-started/cloud.mdx`, import.meta.url), 'utf8');
  expect(tutorial('')).toContain('**Websites**');
  expect(tutorial('')).toContain('six sample pages');
  expect(tutorial('ar/')).toContain('**المواقع**');
  expect(tutorial('ar/')).toContain('أربع صفحات');
  for (const title of ['مرحباً', 'البدء', 'الأدلة', 'دليلك الأول']) expect(tutorial('ar/')).toContain(`**${title}**`);
});
