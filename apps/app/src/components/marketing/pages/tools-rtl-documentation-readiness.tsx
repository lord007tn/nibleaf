import { Button } from '@nibleaf/design-system/components/ui/button';
import { Textarea } from '@nibleaf/design-system/components/ui/textarea';
import { AlertTriangle, ArrowRight, CheckCircle2, Clipboard, HelpCircle, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Eyebrow, MarketingShell, outlineButton, primaryButton } from '@/components/cloud-marketing';
import { useMarketingData } from '@/components/marketing/page-data';
import { trackFirstPublishCta } from '@/lib/first-publish-activation';
import { trackMarketingEvent } from '@/lib/marketing-events';
import { parseAndGradeRtlHtml, RTL_RUBRIC_VERSION, type RtlReadinessResult } from '@/lib/rtl-readiness';
import type { rubricEn } from '@/lib/rtl-readiness.en';
import { bilingualPageHead } from '../bilingual-head';
import { graderEn } from '../copy/rtl-grader.en';
import { isolateLatin } from '../site/isolate-latin';

export const TOOL_PATH = '/tools/rtl-documentation-readiness';
const TOOL_SLUG = 'rtl-documentation-readiness';
const RESULT_EVENT_TYPES = {
  'insufficient evidence': 'insufficient_evidence',
  'material gaps': 'material_gaps',
  'strong evidence': 'strong_evidence',
  'work remaining': 'work_remaining',
} as const;

type Copy = typeof graderEn;

export async function loadGrader(lang: 'en' | 'ar', copy: Copy) {
  const seo = await import('@/lib/marketing-seo');
  const head = bilingualPageHead(seo, {
    lang,
    enPath: TOOL_PATH,
    meta: { title: copy.title, description: copy.description, breadcrumb: [copy.home, copy.heading] },
  });
  return { stars: await seo.getGithubStarsFn(), head };
}

export const load = () => loadGrader('en', graderEn);
export function Page() {
  const { stars } = useMarketingData<typeof load>();
  return (
    <MarketingShell stars={stars}>
      <Grader copy={graderEn} lang="en" />
    </MarketingShell>
  );
}

const SAMPLE_HTML = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="دليل عربي لاختبار وثائق المنتج.">
  <meta property="og:locale" content="ar_AR">
  <title>اختبار وثائق المنتج العربية</title>
  <link rel="canonical" href="https://docs.example.com/ar/test">
  <link rel="alternate" hreflang="ar" href="https://docs.example.com/ar/test">
  <link rel="alternate" hreflang="en" href="https://docs.example.com/en/test">
  <link rel="alternate" hreflang="x-default" href="https://docs.example.com/en/test">
  <style>
    :not(pre) > code { direction: ltr; unicode-bidi: isolate; }
    pre { direction: ltr; text-align: left; }
    @media (max-width: 48rem) { nav { position: static; } }
  </style>
</head>
<body>
  <a href="#content">تخط إلى المحتوى</a>
  <nav aria-label="التنقل الرئيسي"><a href="/ar/test">الاختبار</a></nav>
  <main id="content">
    <h1>اختبار وثائق المنتج العربية</h1>
    <p>شغّل <code>docker compose up -d</code> ثم افتح <code>/docs?v=2</code>.</p>
    <label for="search">البحث</label>
    <input id="search" type="search" placeholder="ابحث في التوثيق">
    <pre><code>curl https://docs.example.com</code></pre>
  </main>
</body>
</html>`;

export function Grader({ copy, lang, rubric }: ViewProps & { rubric?: typeof rubricEn }) {
  const t = (text: string) => isolateLatin(text, lang);
  const [html, setHtml] = useState(SAMPLE_HTML);
  const [result, setResult] = useState<RtlReadinessResult | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  const analyze = () => {
    trackMarketingEvent('free_tool_started', {
      input_mode: 'html',
      page_path: lang === 'ar' ? `/ar${TOOL_PATH}` : TOOL_PATH,
      product: 'nibleaf',
      rubric_version: RTL_RUBRIC_VERSION,
      tool_slug: TOOL_SLUG,
    });
    let next: RtlReadinessResult;
    try {
      next = parseAndGradeRtlHtml(html, rubric);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      setResult(null);
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setResult(next);
    setCopied(false);
    setCopyError(null);
    trackMarketingEvent('free_tool_completed', {
      category_count: next.categories.length,
      checks_run: next.checksRun,
      checks_unknown: next.checksUnknown,
      product: 'nibleaf',
      result_type: RESULT_EVENT_TYPES[next.band],
      rubric_version: next.rubricVersion,
      tool_slug: TOOL_SLUG,
    });
  };

  const copyResult = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(
        JSON.stringify(
          lang === 'ar'
            ? { ...result, bandLabel: copy[result.band], checks: result.checks.map((check) => ({ ...check, statusLabel: copy[check.status] })) }
            : result,
          null,
          2,
        ),
      );
      setCopied(true);
      setCopyError(null);
    } catch {
      setCopied(false);
      setCopyError(copy.error);
    }
  };

  const trackCta = (destination: 'sample_project_signup' | 'fixture_corpus', placement: 'result_bridge') =>
    trackMarketingEvent('free_tool_cta_clicked', {
      destination,
      placement,
      product: 'nibleaf',
      tool_slug: TOOL_SLUG,
    });

  return (
    <>
      <section className="border-border border-b">
        <div className="mx-auto max-w-4xl px-6 py-16 text-center sm:py-20">
          <div className="flex justify-center">
            <Eyebrow>{copy.eyebrow}</Eyebrow>
          </div>
          <h1 className="mt-4 text-balance font-semibold text-4xl tracking-tight sm:text-5xl">{copy.heading}</h1>
          <p className="mx-auto mt-4 max-w-3xl text-balance text-lg text-muted-foreground leading-relaxed">{t(copy.intro)}</p>
          <div className="mx-auto mt-6 flex max-w-2xl items-start gap-3 rounded-xl border border-emerald-500/25 bg-emerald-500/8 p-4 text-start text-sm">
            <ShieldCheck className="mt-0.5 size-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <p>
              <strong>{t(copy.privacy)}</strong> {copy.privacyBody}
            </p>
          </div>
        </div>
      </section>

      <section className="mx-auto grid max-w-6xl gap-8 px-6 py-14 lg:grid-cols-[1.05fr_0.95fr]">
        <div>
          <div className="flex items-end justify-between gap-4 rtl:max-sm:flex-col rtl:max-sm:items-start rtl:max-sm:gap-2">
            <div>
              <h2 className="font-semibold text-2xl tracking-tight">{t(copy.input)}</h2>
              <p className="mt-1 text-muted-foreground text-sm">{t(copy.hint)}</p>
            </div>
            <span className="shrink-0 rounded-full border border-border px-2.5 py-1 font-mono text-muted-foreground text-xs">
              {copy.rubric} <bdi dir="ltr">{RTL_RUBRIC_VERSION}</bdi>
            </span>
          </div>
          <Textarea
            aria-label={copy.aria}
            dir="ltr"
            className="mt-5 min-h-[34rem] resize-y font-mono text-xs leading-relaxed"
            aria-invalid={invalid}
            aria-describedby={invalid ? 'grader-error' : undefined}
            onChange={(event) => {
              setHtml(event.target.value);
              setInvalid(false);
            }}
            spellCheck={false}
            value={html}
          />
          {invalid ? (
            <p role="alert" id="grader-error" className="mt-2 text-destructive text-sm">
              {t(copy.invalid)}
            </p>
          ) : null}
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button className="h-11 px-5" disabled={!html.trim()} onClick={analyze} type="button">
              {t(copy.analyze)}
            </Button>
            <button
              className={outlineButton}
              onClick={() => {
                setInvalid(false);
                setHtml(SAMPLE_HTML);
                setResult(null);
              }}
              type="button"
            >
              {copy.restore}
            </button>
          </div>
        </div>

        <div aria-live="polite">
          {result ? (
            <ResultPanel copy={copy} lang={lang} copyError={copyError} onCopy={copyResult} copied={copied} result={result} />
          ) : (
            <EmptyResult copy={copy} lang={lang} />
          )}
        </div>
      </section>

      <section className="border-border border-y bg-card/40">
        <div className="mx-auto max-w-5xl px-6 py-16">
          <h2 className="font-semibold text-3xl tracking-tight">{copy.limits}</h2>
          <div className="mt-8 grid gap-5 md:grid-cols-2">
            <EvidenceCard title={copy.known} items={copy.knownItems} lang={lang} />
            <EvidenceCard title={copy.unverified} items={copy.unknownItems} lang={lang} />
          </div>
          <p className="mt-6 text-muted-foreground text-sm leading-relaxed">
            {copy.before}{' '}
            <a className="underline underline-offset-4" href={lang === 'ar' ? '/ar/documentation-platforms' : '/documentation-platforms'}>
              {copy.compare}
            </a>
            {copy.after}
          </p>
        </div>
      </section>

      <section className="mx-auto max-w-5xl px-6 py-16">
        <div className="rounded-2xl border border-border bg-foreground px-8 py-12 text-background sm:px-12">
          <h2 className="font-semibold text-3xl tracking-tight">{copy.project}</h2>
          <p className="mt-3 max-w-2xl text-background/75 leading-relaxed">{t(copy.projectBody)}</p>
          <div className="mt-7 flex flex-wrap gap-3">
            <a
              className={`${primaryButton} group`}
              href="/sign-up?intent=first-publish&utm_source=rtl_grader&utm_medium=free_tool&utm_campaign=rtl_readiness"
              onClick={() => {
                trackFirstPublishCta('rtl_readiness_grader');
                trackCta('sample_project_signup', 'result_bridge');
              }}
            >
              {copy.signup}{' '}
              <ArrowRight className="size-4 transition-transform ltr:group-hover:translate-x-0.5 rtl:rotate-180 rtl:group-hover:-translate-x-0.5" />
            </a>
          </div>
        </div>
      </section>
    </>
  );
}

type ViewProps = { copy: Copy; lang: 'en' | 'ar' };
function EmptyResult({ copy, lang }: ViewProps) {
  return (
    <div className="flex min-h-[34rem] flex-col items-center justify-center rounded-2xl border border-border border-dashed bg-card/30 p-8 text-center">
      <HelpCircle className="size-10 text-muted-foreground" />
      <h2 className="mt-4 font-semibold text-xl">{copy.empty}</h2>
      <p className="mt-2 max-w-sm text-muted-foreground text-sm">{isolateLatin(copy.emptyBody, lang)}</p>
    </div>
  );
}

function ResultPanel({
  copy,
  lang,
  copied,
  copyError,
  onCopy,
  result,
}: {
  copy: Copy;
  lang: 'en' | 'ar';
  copied: boolean;
  copyError: string | null;
  onCopy: () => void;
  result: RtlReadinessResult;
}) {
  return (
    <div className="rounded-2xl border border-border bg-card p-6 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="font-medium text-muted-foreground text-xs uppercase tracking-wider">{copy.score}</p>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-semibold text-5xl tracking-tight">{result.score ?? '—'}</span>
            <span className="text-muted-foreground">{copy.outOf}</span>
          </div>
          <p className="mt-2 font-medium capitalize">{copy[result.band]}</p>
        </div>
        <button className={outlineButton} onClick={onCopy} type="button">
          <Clipboard className="size-4" /> {copied ? copy.copied : isolateLatin(copy.copy, lang)}
        </button>
      </div>
      {copyError ? <p className="mt-3 text-amber-700 text-sm dark:text-amber-300">{copyError}</p> : null}
      <div className="mt-6 grid grid-cols-3 gap-3 text-center text-sm">
        <Metric value={`${result.coverage}%`} label={copy.covered} />
        <Metric value={String(result.checksRun)} label={copy.scored} />
        <Metric value={String(result.checksUnknown)} label={copy.unknown} />
      </div>
      <div className="mt-7 space-y-3">
        {result.categories.map((category) => (
          <div className="rounded-lg border border-border bg-background p-4" key={category.id}>
            <div className="flex items-start justify-between gap-3">
              <h3 className="font-medium text-sm">{isolateLatin(category.label, lang)}</h3>
              <span className="font-mono text-muted-foreground text-xs">
                <bdi className="whitespace-nowrap" dir="ltr">
                  {category.score ?? '—'} / 100
                </bdi>
              </span>
            </div>
            <p className="mt-1 text-muted-foreground text-xs">
              <bdi dir="ltr">
                {category.knownWeight}/{category.totalWeight}
              </bdi>{' '}
              {copy.weight} · {category.unknownChecks} {copy.unknown}
            </p>
          </div>
        ))}
      </div>
      <details className="mt-6 rounded-lg border border-border bg-background px-4" open>
        <summary className="cursor-pointer py-4 font-medium text-sm">{copy.all}</summary>
        <div className="divide-y divide-border border-border border-t">
          {result.checks.map((check) => (
            <CheckRow copy={copy} check={check} key={check.id} />
          ))}
        </div>
      </details>
    </div>
  );
}

function CheckRow({ check, copy }: { copy: Copy; check: RtlReadinessResult['checks'][number] }) {
  const Icon = check.status === 'pass' ? CheckCircle2 : check.status === 'fail' ? AlertTriangle : HelpCircle;
  const color =
    check.status === 'pass'
      ? 'text-emerald-600 dark:text-emerald-400'
      : check.status === 'fail'
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-muted-foreground';
  return (
    <div className="py-4 text-sm [overflow-wrap:anywhere]">
      <div className="flex items-start gap-2">
        <Icon aria-hidden="true" className={`mt-0.5 size-4 shrink-0 ${color}`} />
        <span className="sr-only">
          {copy.status} {copy[check.status]}
        </span>
        <div>
          <p className="font-medium">{check.label ?? check.id}</p>
          <p className="mt-1 text-muted-foreground">{check.actual}</p>
        </div>
      </div>
      <div className="mt-3 space-y-1 ps-6 text-xs">
        <p>
          <strong>{copy.expected}</strong> {check.expected}
        </p>
        <p>
          <strong>{copy.reproduce}</strong> {check.reproduction}
        </p>
      </div>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border bg-background p-3">
      <p dir="ltr" className="font-semibold text-lg">
        {value}
      </p>
      <p className="mt-0.5 text-muted-foreground text-xs">{label}</p>
    </div>
  );
}

function EvidenceCard({ items, title, lang }: { lang: 'ar' | 'en'; items: string[]; title: string }) {
  return (
    <div className="rounded-xl border border-border bg-background p-6">
      <h3 className="font-semibold text-lg">{title}</h3>
      <ul className="mt-4 space-y-2 text-muted-foreground text-sm">
        {items.map((item) => (
          <li className="flex gap-2" key={item}>
            <span className="text-primary">•</span>
            <span>{isolateLatin(item, lang)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
