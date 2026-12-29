import { createHash } from 'node:crypto';
import { assetReferenceText } from '@nibleaf/shared/asset-references';
import type { SiteSnapshot } from '@nibleaf/shared/site';
import { TtlCache } from './lru';

const PUBLIC_FILES = '/api/public/assets/';
/** Longer than any stored file name. */
const NAME_WINDOW = 1024;

const shownPages = (snapshot: SiteSnapshot) => snapshot.pages.filter((page) => !page.hidden);
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const mapStrings = (value: unknown, change: (text: string) => string): unknown => {
  if (typeof value === 'string') return change(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, change));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapStrings(item, change)]));
  return value;
};

/**
 * A pull request preview shows pages that may not be published, so readers may
 * not load their files from the public address. Its pages get addresses under the
 * preview's own token instead. Addresses on another host stay as they are.
 */
export const withPreviewFiles = (snapshot: SiteSnapshot, token: string, appUrl: string): SiteSnapshot => {
  const address = new RegExp(
    `(${escapeRegExp(new URL(appUrl).origin)}|(?<![\\w.:-]))${PUBLIC_FILES}(?=projects/${escapeRegExp(snapshot.project.id)}/assets/)`,
    'g',
  );
  const pages = mapStrings(snapshot.pages, (text) => text.replace(address, `$1/api/public/git/previews/${token}/files/`));
  return { ...snapshot, pages: pages as SiteSnapshot['pages'] };
};

/** The text from each address of the site's own files on, in the pages a preview
 *  shows: enough to look a name up, without keeping the pages. */
const fileNames = (snapshot: SiteSnapshot): string[] => {
  const text = assetReferenceText(shownPages(snapshot));
  const prefix = `projects/${snapshot.project.id}/assets/`;
  const names = new Set<string>();
  for (let at = text.indexOf(prefix); at >= 0; at = text.indexOf(prefix, at + prefix.length)) names.add(text.slice(at, at + NAME_WINDOW));
  return [...names];
};

/** One page shows many images: the preview is read once for them, for one visitor. */
const recent = new TtlCache<string, Promise<string[]>>(100, 15_000);

/** Whether the pages of a preview use a stored file. `open` reads the preview for
 *  this visitor and throws when they may not see it. */
export const previewUsesFile = async (token: string, key: string, headers: Headers, open: () => Promise<SiteSnapshot>): Promise<boolean> => {
  const visitor = createHash('sha256')
    .update(JSON.stringify([token, headers.get('cookie'), headers.get('authorization')]))
    .digest('hex');
  let names = recent.get(visitor);
  if (!names) {
    names = open().then(fileNames);
    recent.set(visitor, names);
    names.catch(() => recent.delete(visitor));
  }
  // From the start only: the text can go on to name another site's file.
  return (await names).some((name) => name.startsWith(key));
};
