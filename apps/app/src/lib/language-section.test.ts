// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/functions/site', () => ({ getSitePageFn: vi.fn() }));

import { currentSection } from './language-section';

const VIEWPORT = 800;
const PAGE = 3000;

/** Headings at these distances from the top of the page, in a page scrolled to `scrollY`. */
function page(tops: Record<string, number | 'hidden'>, scrollY: number) {
  vi.stubGlobal('scrollY', scrollY);
  document.body.replaceChildren(
    ...Object.entries(tops).map(([id, top]) => {
      const heading = document.createElement('h2');
      heading.id = id;
      heading.getClientRects = () => (top === 'hidden' ? [] : [{}]) as unknown as DOMRectList;
      heading.getBoundingClientRect = () => ({ top: top === 'hidden' ? 0 : top - scrollY }) as DOMRect;
      return heading;
    }),
  );
  return Object.keys(tops).map((id) => ({ id }));
}

describe('currentSection', () => {
  beforeEach(() => {
    vi.stubGlobal('innerHeight', VIEWPORT);
    Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, value: PAGE });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(document.documentElement, 'scrollHeight');
    window.history.replaceState(null, '', '/');
    document.body.replaceChildren();
  });

  it('is none in the introduction', () => {
    expect(currentSection(page({ first: 400, second: 1200 }, 0))).toBeNull();
    expect(currentSection([])).toBeNull();
  });

  it('is the last heading above a quarter of the viewport', () => {
    expect(currentSection(page({ first: 400, second: 1200, third: 2000 }, 1100))).toBe('second');
    expect(currentSection(page({ first: 400, second: 1200, third: 2000 }, 900))).toBe('first');
  });

  it('is the last section at the end of the page', () => {
    expect(currentSection(page({ first: 400, second: 1200, third: 2900 }, PAGE - VIEWPORT))).toBe('third');
  });

  it('is the section the address names while its heading is on screen', () => {
    window.history.replaceState(null, '', '/guide#third');
    expect(currentSection(page({ first: 400, second: 1200, third: 2000 }, 1500))).toBe('third');
    // The reader has since scrolled away from it.
    expect(currentSection(page({ first: 400, second: 1200, third: 2000 }, 400))).toBe('first');
  });

  it('reads an address with an Arabic section', () => {
    window.history.replaceState(null, '', `/guide#${encodeURIComponent('فهرس-الأحداث')}`);
    expect(currentSection(page({ أول: 400, 'فهرس-الأحداث': 1200 }, 700))).toBe('فهرس-الأحداث');
  });

  it('skips a heading that is not shown or not on the page', () => {
    const headings = page({ first: 400, tab: 'hidden', third: 2000 }, 1000);
    expect(currentSection([...headings, { id: 'missing' }])).toBe('first');
  });
});
