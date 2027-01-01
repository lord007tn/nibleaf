import { NibleafMark } from '@nibleaf/design-system/brand';
import { ArrowRight, Check, ExternalLink, Minus, X } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import type {
  AlternativesRoundup,
  Comparison,
  ComparisonImage,
  FaqEntry,
  FeatureCell,
  FeatureRow,
  Migration,
  PickReasons,
  PricingTable,
} from '@/lib/comparison-data';
import { docusaurusGuide, gitbookGuide, gitGuide, mintlifyGuide, readmeGuide } from './copy/migration-guides';
import type { ComparisonPageCopy, ComparisonSourceKey, MarketingLang, RichText } from './copy/types';
import { MarketingMedia } from './media/marketing-media';
import { MixedDirectionExample } from './mixed-direction-example';
import { codeBlock, codeText } from './site/code-text';
import { isolateLatin } from './site/isolate-latin';
import { Eyebrow, invertedOutlineButton, primaryButton } from './site/primitives';

const featureSources: Record<string, { key: ComparisonSourceKey; href: string }[]> = {
  Mintlify: [
    { key: 'editor', href: 'https://www.mintlify.com/docs/editor/tutorial' },
    { key: 'languages', href: 'https://www.mintlify.com/docs/guides/internationalization' },
    { key: 'headless', href: 'https://www.mintlify.com/docs/guides/custom-frontend' },
    { key: 'staticExport', href: 'https://www.mintlify.com/docs/api/static-export/overview' },
    { key: 'analytics', href: 'https://www.mintlify.com/docs/analytics' },
    { key: 'gitlab', href: 'https://www.mintlify.com/docs/deploy/gitlab' },
    { key: 'bitbucket', href: 'https://www.mintlify.com/docs/deploy/bitbucket' },
    { key: 'multiRepo', href: 'https://www.mintlify.com/docs/deploy/multi-repo' },
    { key: 'selfHosting', href: 'https://www.mintlify.com/pricing' },
  ],
  GitBook: [
    { key: 'plans', href: 'https://www.gitbook.com/pricing' },
    { key: 'rtl', href: 'https://gitbook.com/docs/create-content/formatting#right-to-left-text' },
    { key: 'renderer', href: 'https://github.com/GitbookIO/gitbook' },
  ],
  Docusaurus: [
    { key: 'documentation', href: 'https://docusaurus.io/docs' },
    { key: 'internationalization', href: 'https://docusaurus.io/docs/i18n/introduction' },
  ],
};

/** The words around the data, and the language both are in. */
interface PageLanguage {
  copy: ComparisonPageCopy;
  lang: MarketingLang;
}

export interface ComparisonViewProps extends PageLanguage {
  data: Comparison;
  nibleafPricing: PricingTable;
}

export interface AlternativesViewProps extends PageLanguage {
  data: AlternativesRoundup;
  nibleafPricing: PricingTable;
}

/** Arabic headings keep normal tracking and a taller line: tight tracking breaks up joined letters. */
const arabicHeading = 'rtl:leading-relaxed rtl:tracking-normal';

/**
 * Shared page templates for the /compare/nibleaf-vs-* and /alternatives/* SEO
 * pages, in either marketing language: `comparison-page.tsx` and
 * `arabic-comparison-page.tsx` render them in their own shell. Layout and tokens
 * follow cloud-marketing.tsx. Claims and numbers come from the loader
 * (lib/comparison-data.ts, and its Arabic wording) so they stay dated and
 * sourced; the words around them come from `copy/comparison-page.*.ts`.
 */
export function ComparisonView({ data, nibleafPricing, copy, lang }: ComparisonViewProps) {
  return (
    <>
      <PageHero
        copy={copy}
        lang={lang}
        eyebrow={copy.hero.compareEyebrow}
        heading={data.heading}
        paragraphs={data.directAnswer}
        competitor={data.competitorName}
        asOf={data.competitorPricing.asOf}
      />
      <ProductCapture copy={copy} lang={lang} image={data.image} />
      {data.slug === 'nibleaf-vs-gitbook' || data.slug === 'nibleaf-vs-mintlify' ? <GitbookMintlifyGuideLink copy={copy} lang={lang} /> : null}
      <PricingSection
        copy={copy}
        lang={lang}
        competitor={data.competitorPricing}
        nibleaf={nibleafPricing}
        title={copy.pricing.compareTitle(data.competitorPricing.productName)}
      />
      <FeatureMatrix copy={copy} lang={lang} competitorName={data.competitorName} rows={data.features} />
      <MixedDirectionExample lang={lang} />
      <WhenToPick copy={copy} lang={lang} pickCompetitor={data.pickCompetitor} pickNibleaf={data.pickNibleaf} />
      <VerdictSection copy={copy} lang={lang} paragraphs={data.verdict} />
      <FaqSection copy={copy} lang={lang} faqs={data.faqs} />
      <MarketingCta copy={copy} lang={lang} />
    </>
  );
}

const fields = ['editor', 'git', 'hosting', 'license', 'domains', 'price'] as const;

function AlternativesTable({ data, copy, lang }: Omit<AlternativesViewProps, 'nibleafPricing'>) {
  const labels = copy.alternatives;
  const title = labels.title(data.competitorName);
  return (
    <section
      className="mt-8 overflow-x-auto focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
      aria-label={title}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users need to scroll the table on narrow screens.
      tabIndex={0}
    >
      <table className="w-full min-w-[58rem] table-fixed text-start text-sm leading-relaxed">
        <caption className="sr-only">{title}</caption>
        <thead>
          <tr className="border-border border-b">
            <th scope="col" className="sticky start-0 w-28 bg-background py-3 pe-3 text-start font-medium text-muted-foreground">
              {copy.features.column}
            </th>
            {data.alternatives.map((alt) => (
              <th key={alt.name} scope="col" className="px-3 py-3 text-start font-semibold">
                <span className="flex items-center gap-2">
                  {alt.isNibleaf ? <NibleafMark className="size-4" /> : null}
                  <bdi>{alt.name}</bdi>
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {fields.map((field) => (
            <tr key={field} className="border-border border-b align-top">
              <th className="sticky start-0 bg-background py-3 pe-3 text-start font-medium" scope="row">
                {isolateLatin(labels.fields[field], lang)}
              </th>
              {data.alternatives.map((alt) => {
                const value = alt.facts[field];
                const source = alt.sources?.[field];
                const href = lang === 'ar' ? source?.replace('https://docs.nibleaf.com/', 'https://docs.nibleaf.com/ar/') : source;
                return (
                  <td key={alt.name} className="px-3 py-3 text-muted-foreground">
                    {href && value ? (
                      <a href={href} className="underline underline-offset-4">
                        {isolateLatin(value, lang)}
                      </a>
                    ) : (
                      isolateLatin(value ?? labels.unverified, lang)
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

const alternativeNames = { gitbook: 'GitBook', mintlify: 'Mintlify', readme: 'ReadMe', wikijs: 'Wiki.js' };

export function AlternativesView({ data, nibleafPricing, copy, lang }: AlternativesViewProps) {
  return (
    <>
      <section id="alternatives" className="mx-auto max-w-6xl px-6 pt-10 sm:pt-14">
        <h1 className={`text-balance font-semibold text-4xl tracking-tight sm:text-5xl ${arabicHeading}`}>{isolateLatin(data.heading, lang)}</h1>
        <p className="mt-4 text-lg text-muted-foreground leading-relaxed">{isolateLatin(data.directAnswer[0], lang)}</p>
        <AlternativesTable data={data} copy={copy} lang={lang} />
        {data.sources ? (
          <p className="mt-6 leading-relaxed">
            <Rich text={data.sources} lang={lang} linkClassName="underline underline-offset-4" />
          </p>
        ) : null}
        <h2 className={`mt-12 font-semibold text-3xl tracking-tight ${arabicHeading}`}>
          {isolateLatin(copy.alternatives.title(data.competitorName), lang)}
        </h2>
        <ol className="mt-6 divide-y divide-border">
          {data.alternatives.map((alt) => (
            <li key={alt.name} className="grid gap-3 py-6 sm:grid-cols-[11rem_1fr] sm:gap-8">
              <div className="flex flex-wrap content-start items-baseline gap-2">
                <h3 className="font-semibold text-lg">
                  {alt.isNibleaf ? (
                    alt.name
                  ) : (
                    <a
                      className="inline-flex items-center gap-2 underline underline-offset-4"
                      href={alt.url}
                      rel="noopener noreferrer"
                      target="_blank"
                    >
                      <bdi>{alt.name}</bdi>
                      <ExternalLink className="size-4" aria-hidden="true" />
                    </a>
                  )}
                </h3>
                {alt.isNibleaf ? (
                  <span className="rounded-md bg-muted px-2 py-1 font-medium text-muted-foreground text-xs">{copy.alternatives.ourProduct}</span>
                ) : null}
              </div>
              <div className="space-y-2 leading-relaxed">
                <p>
                  <span className="font-medium">{copy.alternatives.bestFor}</span> {isolateLatin(alt.bestFor, lang)}
                </p>
                <p className="text-muted-foreground">
                  {isolateLatin(alt.description, lang)}
                  {alt.name === 'Docusaurus' ? <DocusaurusGuide lang={lang} /> : null}
                </p>
              </div>
            </li>
          ))}
        </ol>
        {data.exclusion ? (
          <p className="mt-4 text-muted-foreground text-sm leading-relaxed">
            <Rich text={data.exclusion} lang={lang} linkClassName="underline underline-offset-4" />
          </p>
        ) : null}
        <p className="mt-4 text-muted-foreground text-sm leading-relaxed">{isolateLatin(copy.alternatives.checked, lang)}</p>
        <p className="mt-3 text-muted-foreground text-sm leading-relaxed">
          <Rich text={copy.hero.availability} lang={lang} linkClassName="underline underline-offset-2" />
        </p>
        <nav className="mt-6 flex flex-wrap gap-x-6 gap-y-3 text-sm" aria-label={copy.alternatives.navLabel}>
          {Object.entries(alternativeNames)
            .filter(([slug]) => slug !== data.slug)
            .map(([slug, name]) => (
              <a key={name} className="font-medium underline underline-offset-4" href={`${lang === 'ar' ? '/ar' : ''}/alternatives/${slug}`}>
                {isolateLatin(copy.alternatives.link(name), lang)}
              </a>
            ))}
        </nav>
      </section>
      <MigrationSection copy={copy} lang={lang} competitor={data.competitorName} migration={data.migration} />
      <ProductCapture copy={copy} lang={lang} image={data.image} />
      {data.slug === 'gitbook' || data.slug === 'mintlify' ? <GitbookMintlifyGuideLink copy={copy} lang={lang} /> : null}
      <MixedDirectionExample lang={lang} />
      <PricingSection
        copy={copy}
        lang={lang}
        competitor={data.competitorPricing}
        nibleaf={nibleafPricing}
        title={copy.pricing.alternativesTitle(data.competitorName)}
      />
      <FaqSection copy={copy} lang={lang} faqs={data.faqs} />
      <MarketingCta copy={copy} lang={lang} />
    </>
  );
}

/** Copy with links in it, each Latin run isolated in Arabic. */
function Rich({ text, lang, linkClassName }: { text: RichText; lang: MarketingLang; linkClassName: string }) {
  return text.map((part) =>
    typeof part === 'string' ? (
      <Fragment key={part}>{isolateLatin(part, lang)}</Fragment>
    ) : (
      <a key={part.href} className={linkClassName} href={part.href} hrefLang={part.hrefLang}>
        {isolateLatin(part.label, lang)}
      </a>
    ),
  );
}

function ProductCapture({ copy, lang, image }: PageLanguage & { image: ComparisonImage }) {
  return (
    <div className="mx-auto max-w-4xl px-6 pt-12">
      <MarketingMedia lang={lang} media={{ key: image, ...copy.images[image] }} sizes="(max-width: 895px) calc(100vw - 48px), 848px" />
    </div>
  );
}

const OUTCOMES = ['moves', 'changes', 'lost'] as const;

const migrationGuides: Record<string, typeof gitGuide> = { 'Wiki.js': gitGuide, ReadMe: readmeGuide, GitBook: gitbookGuide, Mintlify: mintlifyGuide };

/** What an import keeps, changes and loses, and the guide that explains it. */
function MigrationSection({ copy, lang, competitor, migration }: PageLanguage & { competitor: string; migration: Migration }) {
  const guide = migrationGuides[competitor]?.[lang];
  if (!guide) throw new Error(`Missing migration guide for ${competitor}`);
  return (
    <section className="mx-auto max-w-4xl px-6 pt-20 pb-8" id="migration">
      <h2 className={`font-semibold text-3xl tracking-tight ${arabicHeading}`}>{isolateLatin(copy.migration.title(competitor), lang)}</h2>
      <p className="mt-3 text-muted-foreground leading-relaxed">{codeText(migration.source, lang)}</p>
      <div className="mt-8 grid gap-8 md:grid-cols-3">
        {OUTCOMES.map((outcome) => (
          <div key={outcome} data-outcome={outcome}>
            <h3 className={`font-semibold text-lg ${arabicHeading}`}>{copy.migration.outcomes[outcome]}</h3>
            <ul className="mt-3 list-disc space-y-2 ps-5 text-muted-foreground text-sm leading-relaxed">
              {migration.rows
                .filter((row) => row.outcome === outcome)
                .map((row) => (
                  <li key={row.item} data-item={row.item}>
                    {codeText(row.text, lang)}
                  </li>
                ))}
            </ul>
          </div>
        ))}
      </div>
      {migration.redirect ? (
        <>
          <p className="mt-8 text-muted-foreground leading-relaxed">{codeText(migration.redirect.text, lang)}</p>
          <section
            className="mt-3 overflow-x-auto rounded-lg focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable by keyboard (WCAG 2.1.1, axe scrollable-region-focusable).
            tabIndex={0}
            // Left to right here too, so an Arabic page opens it at the start of the line.
            dir="ltr"
            aria-label={migration.redirect.file}
          >
            <pre className={`${codeBlock} w-max min-w-full`} dir="ltr">
              <code dir="ltr">{migration.redirect.code}</code>
            </pre>
          </section>
        </>
      ) : null}
      <p className="mt-6 text-muted-foreground leading-relaxed">
        <Rich text={[copy.migration.guide, guide, '.']} lang={lang} linkClassName="font-medium text-foreground underline underline-offset-2" />
      </p>
    </section>
  );
}

function GitbookMintlifyGuideLink({ copy, lang }: PageLanguage) {
  return (
    <aside className="mx-auto mt-8 max-w-3xl px-6" aria-label={copy.guide.label}>
      <p className="rounded-xl border border-border bg-card px-5 py-4 text-muted-foreground text-sm leading-relaxed">
        <Rich text={copy.guide.text} lang={lang} linkClassName="font-medium text-foreground underline underline-offset-2" />
      </p>
    </aside>
  );
}

function DocusaurusGuide({ lang }: { lang: MarketingLang }) {
  return (
    <Rich
      text={[lang === 'ar' ? ' لمعرفة كيفية نقل الصفحات عبر Git، راجع ' : ' To bring pages in through Git, see ', docusaurusGuide[lang], '.']}
      lang={lang}
      linkClassName="underline underline-offset-2"
    />
  );
}

function PageHero({
  copy,
  lang,
  eyebrow,
  heading,
  paragraphs,
  competitor,
  asOf,
}: PageLanguage & {
  eyebrow: string;
  heading: string;
  paragraphs: string[];
  competitor: string;
  asOf: string;
}) {
  return (
    <section className="border-border border-b">
      <div className="mx-auto max-w-3xl px-6 py-20">
        <div className="flex justify-center">
          <Eyebrow>{eyebrow}</Eyebrow>
        </div>
        <h1 className={`mt-4 text-balance text-center font-semibold text-4xl tracking-tight sm:text-5xl ${arabicHeading}`}>
          {isolateLatin(heading, lang)}
        </h1>
        {paragraphs.map((p, i) => (
          <p
            key={p}
            className={`mx-auto mt-5 max-w-2xl leading-relaxed ${i === 0 ? 'text-lg text-muted-foreground' : 'text-muted-foreground text-sm'}`}
          >
            {isolateLatin(p, lang)}
          </p>
        ))}
        <p className="mx-auto mt-6 max-w-2xl border-border border-t pt-4 text-muted-foreground text-xs leading-relaxed">
          {isolateLatin(copy.hero.disclosure(asOf), lang)}
        </p>
        <p className="mx-auto mt-4 max-w-2xl text-muted-foreground text-sm leading-relaxed">
          <Rich text={copy.hero.availability} lang={lang} linkClassName="underline underline-offset-2" />
          {competitor === 'Docusaurus' ? <DocusaurusGuide lang={lang} /> : null}
          {competitor === 'GitBook' ? (
            <Rich
              text={[lang === 'ar' ? ' لخطوات نقل الوثائق، راجع ' : ' For migration steps, see ', gitbookGuide[lang], '.']}
              lang={lang}
              linkClassName="underline underline-offset-2"
            />
          ) : null}
        </p>
      </div>
    </section>
  );
}

function PricingSection({
  copy,
  lang,
  competitor,
  nibleaf,
  title,
}: PageLanguage & { competitor: PricingTable; nibleaf: PricingTable; title: string }) {
  return (
    <section className="border-border border-y bg-card/40" id="pricing">
      <div className="mx-auto max-w-6xl px-6 py-20">
        <div className="max-w-2xl">
          <Eyebrow>{copy.pricing.eyebrow}</Eyebrow>
          <h2 className={`mt-4 font-semibold text-3xl tracking-tight ${arabicHeading}`}>{isolateLatin(title, lang)}</h2>
          {competitor.sourceKind !== 'license' ? <p className="mt-3 text-lg text-muted-foreground">{copy.pricing.lead(competitor.asOf)}</p> : null}
        </div>
        <div className="mt-10 grid grid-cols-1 gap-10 lg:grid-cols-2">
          <PricingTableView copy={copy} lang={lang} table={competitor} />
          <PricingTableView copy={copy} lang={lang} table={nibleaf} />
        </div>
      </div>
    </section>
  );
}

function PricingTableView({ copy, lang, table }: PageLanguage & { table: PricingTable }) {
  const external = table.sourceUrl.startsWith('http');
  return (
    <div className="min-w-0">
      <h3 className="font-semibold text-lg tracking-tight">{table.productName}</h3>
      {/* A scrollable region a keyboard can reach, named after its table (MKT-006). */}
      <section
        className="mt-4 overflow-x-auto rounded-xl border border-border bg-card shadow-xs focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable by keyboard (WCAG 2.1.1, axe scrollable-region-focusable).
        tabIndex={0}
        aria-label={table.productName}
      >
        <table className="w-full table-fixed text-start text-sm sm:min-w-[26rem] sm:table-auto">
          <caption className="sr-only">{copy.pricing.caption(table.productName, table.asOf)}</caption>
          <thead>
            <tr className="border-border border-b bg-muted/40 text-muted-foreground">
              <th className="px-2 py-3 text-start font-medium sm:px-4">{copy.pricing.columns.plan}</th>
              <th className="px-2 py-3 text-start font-medium sm:px-4">{copy.pricing.columns.price}</th>
              <th className="px-2 py-3 text-start font-medium sm:px-4">{copy.pricing.columns.includes}</th>
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row) => (
              <tr key={row.plan} className="border-border border-b align-top last:border-0">
                <td className="px-2 py-3 font-medium sm:px-4">{row.plan}</td>
                <td className="px-2 py-3 sm:px-4">{isolateLatin(row.price, lang)}</td>
                <td className="px-2 py-3 text-muted-foreground leading-relaxed sm:px-4">{isolateLatin(row.includes, lang)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      {table.note ? <p className="mt-3 text-muted-foreground text-xs leading-relaxed">{isolateLatin(table.note, lang)}</p> : null}
      <p className="mt-2 text-muted-foreground text-xs">
        {copy.pricing.source.before}
        <a
          className="underline underline-offset-2 hover:text-foreground"
          href={table.sourceUrl}
          {...(external ? { rel: 'noopener noreferrer', target: '_blank' } : {})}
        >
          <bdi>{table.sourceLabel}</bdi>
        </a>
        {copy.pricing.source.after(table.asOf)}
      </p>
    </div>
  );
}

function FeatureMatrix({ copy, lang, competitorName, rows }: PageLanguage & { competitorName: string; rows: FeatureRow[] }) {
  return (
    <section className="mx-auto max-w-4xl px-6 py-20" id="features">
      <div className="max-w-2xl">
        <Eyebrow>{copy.features.eyebrow}</Eyebrow>
        <h2 className={`mt-4 font-semibold text-3xl tracking-tight ${arabicHeading}`}>{isolateLatin(copy.features.title(competitorName), lang)}</h2>
      </div>
      {/* A scrollable region a keyboard can reach, named after its table (MKT-006). */}
      <section
        className="mt-10 overflow-x-auto rounded-xl border border-border bg-card shadow-xs focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable by keyboard (WCAG 2.1.1, axe scrollable-region-focusable).
        tabIndex={0}
        aria-label={copy.features.title(competitorName)}
      >
        <table className="w-full table-fixed text-sm sm:min-w-[34rem] sm:table-auto">
          <caption className="sr-only">{copy.features.caption(competitorName)}</caption>
          <thead>
            <tr className="border-border border-b bg-muted/40">
              <th className="px-2 py-3 text-start font-medium text-muted-foreground sm:px-5">{copy.features.column}</th>
              <th className="w-auto px-2 py-3 font-medium sm:w-40 sm:px-4">
                <span className="flex items-center justify-center gap-1.5">
                  <NibleafMark className="size-4" /> Nibleaf
                </span>
              </th>
              <th className="w-auto px-2 py-3 text-center font-medium text-muted-foreground sm:w-40 sm:px-4">{competitorName}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.feature} className="border-border border-b align-top last:border-0">
                <td className="px-2 py-3.5 sm:px-5">{isolateLatin(row.feature, lang)}</td>
                <td className="bg-primary/5 px-2 py-3.5 sm:px-4">
                  <FeatureCellView copy={copy} lang={lang} cell={row.nibleaf} />
                </td>
                <td className="px-2 py-3.5 sm:px-4">
                  <FeatureCellView copy={copy} lang={lang} cell={row.competitor} muted />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <p className="mt-4 text-muted-foreground text-xs leading-relaxed">
        <Rich text={copy.features.legend} lang={lang} linkClassName="underline underline-offset-2 hover:text-foreground" />
      </p>
      <p className="mt-4 text-muted-foreground text-sm">{copy.features.referencesTitle}</p>
      <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-2 text-sm">
        <li>
          <a className="underline underline-offset-2" href={copy.features.exportsLink.href}>
            {isolateLatin(copy.features.exportsLink.label, lang)}
          </a>
        </li>
        {(featureSources[competitorName] ?? []).map((source) => (
          <li key={source.href}>
            <a className="underline underline-offset-2" href={source.href}>
              {isolateLatin(copy.features.sources[source.key], lang)}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function FeatureCellView({ copy, lang, cell, muted = false }: PageLanguage & { cell: FeatureCell; muted?: boolean }) {
  const icon: Record<string, ReactNode> = {
    yes: <Check className={`size-4 ${muted ? 'text-muted-foreground' : 'text-primary'}`} aria-hidden="true" />,
    no: <X className="size-4 text-muted-foreground/50" aria-hidden="true" />,
    partial: <Minus className="size-4 text-muted-foreground" aria-hidden="true" />,
  };
  const label = copy.features.values[cell.value];
  return (
    <div className="flex flex-col items-center gap-1 text-center">
      {icon[cell.value] ? (
        <span className="flex items-center gap-1.5">
          {icon[cell.value]}
          <span className="sr-only">{label}</span>
        </span>
      ) : (
        <span className={`font-medium text-xs ${cell.value === 'planned' ? 'text-foreground' : 'text-muted-foreground'}`}>{label}</span>
      )}
      {/* Small print on the tinted rows needs full-strength text to pass AA (MKT-006). */}
      {cell.note ? (
        <span className="text-foreground/85 text-xs leading-snug">
          <span className="sr-only">: </span>
          {isolateLatin(cell.note, lang)}
        </span>
      ) : null}
    </div>
  );
}

function WhenToPick({ copy, lang, pickCompetitor, pickNibleaf }: PageLanguage & { pickCompetitor: PickReasons; pickNibleaf: PickReasons }) {
  return (
    <section className="border-border border-y bg-card/40" id="when">
      <div className="mx-auto max-w-6xl px-6 py-20">
        <div className="max-w-2xl">
          <Eyebrow>{copy.choosing.eyebrow}</Eyebrow>
          <h2 className={`mt-4 font-semibold text-3xl tracking-tight ${arabicHeading}`}>{copy.choosing.title}</h2>
          <p className="mt-3 text-lg text-muted-foreground">{copy.choosing.lead}</p>
        </div>
        <div className="mt-10 grid grid-cols-1 gap-6 lg:grid-cols-2">
          <PickCard lang={lang} pick={pickCompetitor} />
          <PickCard lang={lang} pick={pickNibleaf} featured />
        </div>
      </div>
    </section>
  );
}

function PickCard({ lang, pick, featured = false }: { lang: MarketingLang; pick: PickReasons; featured?: boolean }) {
  return (
    <div className={`rounded-xl border bg-card p-7 ${featured ? 'border-primary/30 ring-1 ring-primary/20' : 'border-border'}`}>
      <h3 className={`font-semibold text-lg tracking-tight ${arabicHeading}`}>{isolateLatin(pick.title, lang)}</h3>
      <ul className="mt-5 space-y-3 text-sm">
        {pick.reasons.map((reason) => (
          <li key={reason} className="flex items-start gap-2.5 leading-relaxed">
            <Check className={`mt-0.5 size-4 shrink-0 ${featured ? 'text-primary' : 'text-muted-foreground'}`} />
            <span>{isolateLatin(reason, lang)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function VerdictSection({ copy, lang, paragraphs }: PageLanguage & { paragraphs: string[] }) {
  return (
    <section className="mx-auto max-w-3xl px-6 py-20" id="verdict">
      <Eyebrow>{copy.verdict.eyebrow}</Eyebrow>
      <h2 className={`mt-4 font-semibold text-3xl tracking-tight ${arabicHeading}`}>{copy.verdict.title}</h2>
      {paragraphs.map((p) => (
        <p key={p} className="mt-5 text-muted-foreground leading-relaxed">
          {isolateLatin(p, lang)}
        </p>
      ))}
    </section>
  );
}

function FaqSection({ copy, lang, faqs }: PageLanguage & { faqs: FaqEntry[] }) {
  return (
    <section className="mx-auto max-w-3xl px-6 pb-24" id="faq">
      <div className="flex flex-col items-center text-center">
        <Eyebrow>{copy.faq.eyebrow}</Eyebrow>
        <h2 className={`mt-4 font-semibold text-3xl tracking-tight sm:text-4xl ${arabicHeading}`}>{copy.faq.title}</h2>
      </div>
      <div className="mt-12 divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
        {faqs.map((item) => (
          <details key={item.q} className="group px-6 py-1 open:bg-muted/30">
            <summary className="flex list-none items-center justify-between gap-4 py-4 font-medium">
              <span>{isolateLatin(item.q, lang)}</span>
              <span className="grid size-6 shrink-0 place-items-center rounded-full border border-border text-muted-foreground transition-transform group-open:rotate-45">
                +
              </span>
            </summary>
            <p className="pb-4 text-muted-foreground text-sm leading-relaxed">{isolateLatin(item.a, lang)}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

function MarketingCta({ copy, lang }: PageLanguage) {
  return (
    <section className="mx-auto max-w-5xl px-6 pb-24">
      <div className="relative overflow-hidden rounded-2xl border border-border bg-foreground px-8 py-14 text-center text-background">
        <div
          className="pointer-events-none absolute inset-0 opacity-[0.12]"
          style={{ backgroundImage: 'radial-gradient(var(--background) 1px, transparent 1px)', backgroundSize: '22px 22px' }}
          aria-hidden="true"
        />
        <div className="relative">
          <h2 className={`font-semibold text-3xl tracking-tight ${arabicHeading}`}>{isolateLatin(copy.finalCta.title, lang)}</h2>
          <p className="mx-auto mt-3 max-w-xl text-background/75">{isolateLatin(copy.finalCta.body, lang)}</p>
          <div className="mt-7 flex flex-wrap justify-center gap-3">
            <a className={`${primaryButton} group`} href={copy.finalCta.primary.href}>
              {copy.finalCta.primary.label}{' '}
              <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5 rtl:rotate-180 rtl:group-hover:-translate-x-0.5" />
            </a>
            <a className={invertedOutlineButton} href={copy.finalCta.secondary.href}>
              {copy.finalCta.secondary.label}
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}
