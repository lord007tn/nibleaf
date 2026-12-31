/** @vitest-environment jsdom */
/** The footer's small print: "Privacy choices" joins it only when there is one. */
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MadeWithBadge } from './made-with-badge';

beforeEach(() => {
  vi.stubEnv('VITE_ABUSE_EMAIL', 'report@example.test');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

it('reads the current abuse address or support fallback without changing the site', () => {
  const render = () => renderToStaticMarkup(<MadeWithBadge lang="en" />);
  vi.stubEnv('VITE_SUPPORT_EMAIL', 'help@example.test');
  expect(render()).toContain('mailto:report@example.test');
  vi.stubEnv('VITE_ABUSE_EMAIL', 'invalid');
  expect(render()).toContain('mailto:help@example.test');
  vi.stubEnv('VITE_SUPPORT_EMAIL', '');
  expect(render()).not.toContain('Report abuse');
  expect(separators(render())).toBe(0);
});

const separators = (html: string) => (html.match(/<span aria-hidden="true">·<\/span>/g) ?? []).length;

describe('MadeWithBadge', () => {
  it('has one separator, between the attribution and "Report abuse", when nothing else joins it', () => {
    const html = renderToStaticMarkup(<MadeWithBadge lang="en" />);
    expect(separators(html)).toBe(1);
    expect(html.trimEnd().endsWith('</a></div>')).toBe(true);
  });

  it('adds a separator and the extra small print when given one', () => {
    const html = renderToStaticMarkup(
      <MadeWithBadge lang="en">
        <button type="button">Privacy choices</button>
      </MadeWithBadge>,
    );
    expect(separators(html)).toBe(2);
    expect(html).toContain('Privacy choices');
  });

  it('treats an absent child (a site without consent) as nothing', () => {
    expect(separators(renderToStaticMarkup(<MadeWithBadge lang="en">{null}</MadeWithBadge>))).toBe(1);
  });
});
