import { parseHTML } from 'linkedom';
import { rubricEn } from './rtl-readiness.en';

export const RTL_RUBRIC_VERSION = '0.1.0';

type RtlCheckStatus = 'pass' | 'fail' | 'unknown';

interface RtlReadinessCheck {
  label?: string;
  actual: string;
  category: string;
  expected: string;
  id: string;
  reproduction: string;
  status: RtlCheckStatus;
  weight: number;
}

interface RtlReadinessCategory {
  id: string;
  label: string;
  knownWeight: number;
  passedWeight: number;
  score: number | null;
  totalWeight: number;
  unknownChecks: number;
}

export interface RtlReadinessResult {
  band: 'strong evidence' | 'work remaining' | 'material gaps' | 'insufficient evidence';
  categories: RtlReadinessCategory[];
  checks: RtlReadinessCheck[];
  checksRun: number;
  checksUnknown: number;
  coverage: number;
  rubricVersion: string;
  score: number | null;
}

interface CheckDefinition {
  label: string;
  category: string;
  expected: string;
  id: string;
  reproduction: string;
  run: (document: Document, source: string) => Pick<RtlReadinessCheck, 'actual' | 'status'>;
  weight: number;
}

const CATEGORIES = [
  { id: 'language-direction', weight: 12 },
  { id: 'language-seo', weight: 12 },
  { id: 'mixed-direction', weight: 16 },
  { id: 'navigation', weight: 12 },
  { id: 'search', weight: 16 },
  { id: 'tables-media-api', weight: 10 },
  { id: 'keyboard-semantics', weight: 10 },
  { id: 'mobile-layout', weight: 12 },
] as const;

const ARABIC = /[\u0600-\u06ff]/u;
const LATIN_OR_TECHNICAL = /[A-Za-z]|(?:https?:\/\/)|(?:\/[\w-]+)|(?:--?[a-z])/u;
const SEARCH_CONTROL_SELECTOR =
  'input[type="search"], [role="searchbox"], [role="search"] input, button[aria-label*="search" i], button[aria-label*="بحث"], [data-search]';

const pass = (actual: string) => ({ actual, status: 'pass' as const });
const fail = (actual: string) => ({ actual, status: 'fail' as const });
const unknown = (actual: string) => ({ actual, status: 'unknown' as const });

const styleText = (document: Document) => [...document.querySelectorAll('style')].map((node) => node.textContent ?? '').join('\n');
const normalizedStyle = (value: string) => value.toLowerCase().replace(/\s+/g, ' ');
const hasDirectionRule = (value: string, selectorHint: 'code' | 'pre') => {
  const css = normalizedStyle(value);
  const relevant = css
    .split('}')
    .filter((rule) => rule.includes(selectorHint))
    .join('}');
  return /direction\s*:\s*ltr/u.test(relevant);
};
const hasIsolationRule = (value: string) => {
  const css = normalizedStyle(value);
  const relevant = css
    .split('}')
    .filter((rule) => rule.includes('code') || rule.includes('bdi'))
    .join('}');
  return /unicode-bidi\s*:\s*(?:isolate|isolate-override)/u.test(relevant);
};
const inlineDeclares = (element: Element, property: string, value: string) => {
  const attribute = element.getAttribute(property);
  const style = normalizedStyle(element.getAttribute('style') ?? '');
  return attribute?.toLowerCase() === value || style.includes(`${property}: ${value}`) || style.includes(`${property}:${value}`);
};
const metaContent = (document: Document, selector: string) => document.querySelector(selector)?.getAttribute('content')?.trim() ?? '';

const checksFor = (copy: typeof rubricEn): CheckDefinition[] => [
  {
    id: 'root-language',
    category: 'language-direction',
    weight: 4,
    ...copy.rootLanguage,
    run: (document) => {
      const language = document.documentElement.getAttribute('lang')?.trim() ?? '';
      if (!language) return fail(copy.rootLanguage.fail);
      return /^ar(?:-|$)/iu.test(language) ? pass(copy.rootLanguage.pass(language)) : fail(copy.rootLanguage.otherLanguage(language));
    },
  },
  {
    id: 'root-direction',
    category: 'language-direction',
    weight: 4,
    ...copy.rootDirection,
    run: (document) => {
      const root = document.documentElement.getAttribute('dir')?.toLowerCase();
      if (root === 'rtl') return pass(copy.rootDirection.pass);
      const rtlMain = document.querySelector('main[dir="rtl"], [lang^="ar"][dir="rtl"]');
      return rtlMain ? pass(copy.rootDirection.contentRoot) : fail(copy.rootDirection.fail(root));
    },
  },
  {
    id: 'ltr-islands',
    category: 'language-direction',
    weight: 4,
    ...copy.ltrIslands,
    run: (document, source) => {
      const code = [...document.querySelectorAll('code')];
      if (code.length === 0) return unknown(copy.ltrIslands.unknown);
      const css = styleText(document) || source;
      const declared = code.some((element) => inlineDeclares(element, 'dir', 'ltr')) || hasDirectionRule(css, 'code');
      return declared ? pass(copy.ltrIslands.pass) : fail(copy.ltrIslands.fail);
    },
  },
  {
    id: 'canonical',
    category: 'language-seo',
    weight: 3,
    ...copy.canonical,
    run: (document) => {
      const canonicals = [...document.querySelectorAll('link[rel="canonical"]')].map((link) => link.getAttribute('href') ?? '').filter(Boolean);
      if (canonicals.length !== 1) return fail(copy.canonical.fail(canonicals.length));
      return /^https:\/\//u.test(canonicals[0] ?? '') ? pass(copy.canonical.pass(canonicals[0])) : fail(copy.canonical.relative(canonicals[0]));
    },
  },
  {
    id: 'hreflang-set',
    category: 'language-seo',
    weight: 5,
    ...copy.hreflangSet,
    run: (document) => {
      const alternates = new Map(
        [...document.querySelectorAll('link[rel="alternate"][hreflang]')].map((link) => [
          link.getAttribute('hreflang')?.toLowerCase() ?? '',
          link.getAttribute('href') ?? '',
        ]),
      );
      const missing = ['ar', 'en', 'x-default'].filter((key) => !alternates.get(key));
      return missing.length === 0 ? pass(copy.hreflangSet.pass) : fail(copy.hreflangSet.fail(missing.join(', ')));
    },
  },
  {
    id: 'arabic-metadata',
    category: 'language-seo',
    weight: 4,
    ...copy.arabicMetadata,
    run: (document) => {
      const title = document.title.trim();
      const description = metaContent(document, 'meta[name="description"]');
      const locale = metaContent(document, 'meta[property="og:locale"]');
      const failures = [
        !ARABIC.test(title) && 'title',
        !ARABIC.test(description) && 'description',
        !/^ar(?:_|-|$)/iu.test(locale) && 'og:locale',
      ].filter(Boolean);
      return failures.length === 0 ? pass(copy.arabicMetadata.pass(locale)) : fail(copy.arabicMetadata.fail(failures.join(', ')));
    },
  },
  {
    id: 'inline-code-isolation',
    category: 'mixed-direction',
    weight: 6,
    ...copy.inlineCodeIsolation,
    run: (document, source) => {
      const inline = [...document.querySelectorAll('code')].filter((element) => element.parentElement?.tagName !== 'PRE');
      if (inline.length === 0) return unknown(copy.inlineCodeIsolation.unknown);
      const css = styleText(document) || source;
      const direction = inline.some((element) => inlineDeclares(element, 'dir', 'ltr')) || hasDirectionRule(css, 'code');
      const isolation = inline.some((element) => /isolate/u.test(normalizedStyle(element.getAttribute('style') ?? ''))) || hasIsolationRule(css);
      return direction && isolation ? pass(copy.inlineCodeIsolation.pass) : fail(copy.inlineCodeIsolation.fail(direction, isolation));
    },
  },
  {
    id: 'block-code-direction',
    category: 'mixed-direction',
    weight: 4,
    ...copy.blockCodeDirection,
    run: (document, source) => {
      const blocks = [...document.querySelectorAll('pre')];
      if (blocks.length === 0) return unknown(copy.blockCodeDirection.unknown);
      const css = normalizedStyle(styleText(document) || source);
      const direction = blocks.some((element) => inlineDeclares(element, 'dir', 'ltr')) || hasDirectionRule(css, 'pre');
      const alignment =
        blocks.some((element) => normalizedStyle(element.getAttribute('style') ?? '').includes('text-align:left')) ||
        /pre[^}]*text-align\s*:\s*left/u.test(css);
      return direction && alignment ? pass(copy.blockCodeDirection.pass) : fail(copy.blockCodeDirection.fail(direction, alignment));
    },
  },
  {
    id: 'mixed-sample',
    category: 'mixed-direction',
    weight: 3,
    ...copy.mixedSample,
    run: (document) => {
      const candidates = [...document.querySelectorAll('p, li, blockquote')].map((element) => element.textContent ?? '');
      return candidates.some((text) => ARABIC.test(text) && LATIN_OR_TECHNICAL.test(text))
        ? pass(copy.mixedSample.pass)
        : unknown(copy.mixedSample.unknown);
    },
  },
  {
    id: 'bidi-markup',
    category: 'mixed-direction',
    weight: 3,
    ...copy.bidiMarkup,
    run: (document, source) => {
      if (document.querySelector('bdi, bdo')) return pass(copy.bidiMarkup.pass);
      return hasIsolationRule(styleText(document) || source) ? pass(copy.bidiMarkup.css) : unknown(copy.bidiMarkup.unknown);
    },
  },
  {
    id: 'navigation-landmark',
    category: 'navigation',
    weight: 3,
    ...copy.navigationLandmark,
    run: (document) => {
      const navs = [...document.querySelectorAll('nav')];
      if (navs.length === 0) return fail(copy.navigationLandmark.fail);
      return navs.some((nav) => nav.hasAttribute('aria-label') || nav.hasAttribute('aria-labelledby'))
        ? pass(copy.navigationLandmark.pass)
        : fail(copy.navigationLandmark.unlabelled);
    },
  },
  {
    id: 'breadcrumbs',
    category: 'navigation',
    weight: 3,
    ...copy.breadcrumbs,
    run: (document) => {
      const breadcrumb = document.querySelector('[aria-label*="breadcrumb" i], [aria-label*="مسار"], [aria-label*="فتات"], [data-breadcrumb]');
      if (!breadcrumb) return unknown(copy.breadcrumbs.unknown);
      return breadcrumb.querySelectorAll('a').length > 0 ? pass(copy.breadcrumbs.pass) : fail(copy.breadcrumbs.fail);
    },
  },
  {
    id: 'directional-navigation-render',
    category: 'navigation',
    weight: 6,
    ...copy.directionalNavigationRender,
    run: () => unknown(copy.directionalNavigationRender.unknown),
  },
  {
    id: 'search-interface',
    category: 'search',
    weight: 4,
    ...copy.searchInterface,
    run: (document) => {
      const control = document.querySelector(SEARCH_CONTROL_SELECTOR);
      if (!control) return fail(copy.searchInterface.fail);
      const label = control.getAttribute('aria-label') || control.getAttribute('placeholder') || control.textContent || '';
      return label.trim() ? pass(copy.searchInterface.pass(label.trim())) : fail(copy.searchInterface.unlabelled);
    },
  },
  {
    id: 'arabic-search-prompt',
    category: 'search',
    weight: 4,
    ...copy.arabicSearchPrompt,
    run: (document) => {
      const control = document.querySelector(SEARCH_CONTROL_SELECTOR);
      if (!control) return unknown(copy.arabicSearchPrompt.unknown);
      const label = `${control.getAttribute('aria-label') ?? ''} ${control.getAttribute('placeholder') ?? ''} ${control.textContent ?? ''}`;
      return ARABIC.test(label) ? pass(copy.arabicSearchPrompt.pass) : fail(copy.arabicSearchPrompt.fail);
    },
  },
  {
    id: 'search-behavior',
    category: 'search',
    weight: 8,
    ...copy.searchBehavior,
    run: () => unknown(copy.searchBehavior.unknown),
  },
  {
    id: 'table-overflow',
    category: 'tables-media-api',
    weight: 3,
    ...copy.tableOverflow,
    run: (document, source) => {
      const tables = [...document.querySelectorAll('table')];
      if (tables.length === 0) return unknown(copy.tableOverflow.unknown);
      const css = normalizedStyle(styleText(document) || source);
      const scrollable = tables.some((table) => {
        let ancestor = table.parentElement;
        while (ancestor) {
          const inline = normalizedStyle(ancestor.getAttribute('style') ?? '');
          if (/overflow(?:-x)?\s*:\s*(?:auto|scroll)/u.test(inline)) return true;
          const classes = (ancestor.getAttribute('class') ?? '').split(/\s+/u).filter(Boolean);
          if (classes.some((name) => /^(?:overflow|overflow-x)-(?:auto|scroll)$/u.test(name))) return true;
          const matchingRule = css
            .split('}')
            .some((rule) => classes.some((name) => rule.includes(`.${name}`)) && /overflow(?:-x)?\s*:\s*(?:auto|scroll)/u.test(rule));
          if (matchingRule) return true;
          ancestor = ancestor.parentElement;
        }
        return false;
      });
      return scrollable ? pass(copy.tableOverflow.pass) : fail(copy.tableOverflow.fail);
    },
  },
  {
    id: 'media-alternatives',
    category: 'tables-media-api',
    weight: 3,
    ...copy.mediaAlternatives,
    run: (document) => {
      const images = [...document.querySelectorAll('img')];
      if (images.length === 0) return unknown(copy.mediaAlternatives.unknown);
      const missing = images.filter((image) => !image.getAttribute('alt')?.trim()).length;
      const uncaptained = [...document.querySelectorAll('figure')].filter(
        (figure) => figure.querySelector('img') && !figure.querySelector('figcaption')?.textContent?.trim(),
      ).length;
      return missing === 0 && uncaptained === 0
        ? pass(copy.mediaAlternatives.pass(images.length))
        : fail(copy.mediaAlternatives.fail(missing, uncaptained));
    },
  },
  {
    id: 'code-samples',
    category: 'tables-media-api',
    weight: 2,
    ...copy.codeSamples,
    run: (document) => (document.querySelector('pre code') ? pass(copy.codeSamples.pass) : unknown(copy.codeSamples.unknown)),
  },
  {
    id: 'api-controls-render',
    category: 'tables-media-api',
    weight: 2,
    ...copy.apiControlsRender,
    run: () => unknown(copy.apiControlsRender.unknown),
  },
  {
    id: 'document-landmarks',
    category: 'keyboard-semantics',
    weight: 3,
    ...copy.documentLandmarks,
    run: (document) =>
      document.querySelector('main') && document.querySelector('nav') ? pass(copy.documentLandmarks.pass) : fail(copy.documentLandmarks.fail),
  },
  {
    id: 'control-labels',
    category: 'keyboard-semantics',
    weight: 3,
    ...copy.controlLabels,
    run: (document) => {
      const controls = [...document.querySelectorAll('button, input:not([type="hidden"]), select, textarea')];
      if (controls.length === 0) return unknown(copy.controlLabels.unknown);
      const labels = new Set([...document.querySelectorAll('label[for]')].map((label) => label.getAttribute('for')));
      const unnamed = controls.filter((control) => {
        const text = control.textContent?.trim();
        const id = control.getAttribute('id');
        return !(
          text ||
          control.getAttribute('aria-label') ||
          control.getAttribute('aria-labelledby') ||
          control.getAttribute('title') ||
          control.closest('label') ||
          (id && labels.has(id))
        );
      });
      return unnamed.length === 0 ? pass(copy.controlLabels.pass(controls.length)) : fail(copy.controlLabels.fail(unnamed.length, controls.length));
    },
  },
  {
    id: 'skip-link',
    category: 'keyboard-semantics',
    weight: 2,
    ...copy.skipLink,
    run: (document) => {
      const link = [...document.querySelectorAll('a[href^="#"]')].find((candidate) => /skip|تخط/u.test(candidate.textContent ?? ''));
      return link ? pass(copy.skipLink.pass(link.getAttribute('href'))) : fail(copy.skipLink.fail);
    },
  },
  {
    id: 'focus-order-render',
    category: 'keyboard-semantics',
    weight: 2,
    ...copy.focusOrderRender,
    run: () => unknown(copy.focusOrderRender.unknown),
  },
  {
    id: 'viewport',
    category: 'mobile-layout',
    weight: 4,
    ...copy.viewport,
    run: (document) => {
      const viewport = metaContent(document, 'meta[name="viewport"]');
      return /width\s*=\s*device-width/iu.test(viewport) ? pass(copy.viewport.pass(viewport)) : fail(copy.viewport.fail(viewport));
    },
  },
  {
    id: 'responsive-rules',
    category: 'mobile-layout',
    weight: 3,
    ...copy.responsiveRules,
    run: (document, source) => {
      const css = styleText(document) || source;
      const classes = [...document.querySelectorAll('[class]')].map((element) => element.getAttribute('class') ?? '').join(' ');
      return /@media\s*\(/u.test(css) || /(?:sm|md|lg|xl):[\w-]+/u.test(classes)
        ? pass(copy.responsiveRules.pass)
        : unknown(copy.responsiveRules.unknown);
    },
  },
  {
    id: 'mobile-render',
    category: 'mobile-layout',
    weight: 5,
    ...copy.mobileRender,
    run: () => unknown(copy.mobileRender.unknown),
  },
];

function gradeRtlDocument(document: Document, source: string, copy: typeof rubricEn): RtlReadinessResult {
  const checks = checksFor(copy).map(
    (definition): RtlReadinessCheck => ({
      ...(definition.label === definition.id ? {} : { label: definition.label }),
      id: definition.id,
      category: definition.category,
      weight: definition.weight,
      expected: definition.expected,
      reproduction: definition.reproduction,
      ...definition.run(document, source),
    }),
  );
  const known = checks.filter((check) => check.status !== 'unknown');
  const knownWeight = known.reduce((sum, check) => sum + check.weight, 0);
  const passedWeight = known.filter((check) => check.status === 'pass').reduce((sum, check) => sum + check.weight, 0);
  const score = knownWeight > 0 ? Math.round((passedWeight / knownWeight) * 100) : null;
  const coverage = Math.round(knownWeight);
  const band =
    coverage < 60 || score === null ? 'insufficient evidence' : score >= 85 ? 'strong evidence' : score >= 65 ? 'work remaining' : 'material gaps';
  const categories = CATEGORIES.map((category): RtlReadinessCategory => {
    const categoryChecks = checks.filter((check) => check.category === category.id);
    const categoryKnown = categoryChecks.filter((check) => check.status !== 'unknown');
    const categoryKnownWeight = categoryKnown.reduce((sum, check) => sum + check.weight, 0);
    const categoryPassedWeight = categoryKnown.filter((check) => check.status === 'pass').reduce((sum, check) => sum + check.weight, 0);
    return {
      id: category.id,
      label: copy.categories[category.id],
      knownWeight: categoryKnownWeight,
      passedWeight: categoryPassedWeight,
      score: categoryKnownWeight > 0 ? Math.round((categoryPassedWeight / categoryKnownWeight) * 100) : null,
      totalWeight: category.weight,
      unknownChecks: categoryChecks.filter((check) => check.status === 'unknown').length,
    };
  });
  return {
    band,
    categories,
    checks,
    checksRun: known.length,
    checksUnknown: checks.length - known.length,
    coverage,
    rubricVersion: RTL_RUBRIC_VERSION,
    score,
  };
}

/** Parse untrusted markup without attaching it to the browser DOM. LinkeDOM
 * does not execute scripts or fetch image, iframe, or stylesheet resources. */
export function parseAndGradeRtlHtml(html: string, copy = rubricEn): RtlReadinessResult {
  const { document } = parseHTML(html);
  if (!document.documentElement) throw new SyntaxError('Missing HTML element');
  return gradeRtlDocument(document as unknown as Document, html, copy);
}
