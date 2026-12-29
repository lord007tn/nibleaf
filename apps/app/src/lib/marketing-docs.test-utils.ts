import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import docs from '../../../../docs/docs.json';

// The published group slug can differ from the source directory.
export const publishedDocs = new Set<string>();
for (const { language, groups } of docs.navigation.languages) {
  const prefix = language === 'en' ? '' : `${language}/`;
  for (const group of groups) {
    for (const page of group.pages) {
      const source = join(import.meta.dirname, '../../../../docs', page);
      if (existsSync(`${source}.mdx`) || existsSync(`${source}.md`)) {
        publishedDocs.add(`https://docs.nibleaf.com/${prefix}${group['x-nibleaf'].slug}/${basename(page)}`);
      }
    }
  }
}
