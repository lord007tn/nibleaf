import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ChangelogEntry, SiteShell } from '@/hooks/api/types';
import { SiteChangelogView } from './site-changelog';

// An API server from before the count was removed still sends `pages`.
const release = { version: 7, date: '2026-08-21T10:00:00.000Z', title: 'Search', pages: 48 };
const entries: ChangelogEntry[] = [release];

describe('SiteChangelogView', () => {
  it.each([
    ['en', 'Release', 'Aug 21, 2026'],
    ['ar', 'إصدار', '2026'],
  ])('shows the version, title and date of a release, and no page count (%s)', (activeLanguage, badge, date) => {
    const html = renderToStaticMarkup(<SiteChangelogView entries={entries} site={{ activeLanguage } as SiteShell} />);
    for (const shown of ['v7', 'Search', badge, date]) expect(html).toContain(shown);
    expect(html).not.toContain('48');
    expect(html).not.toContain('·');
  });
});
