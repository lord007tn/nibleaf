import { ArrowRight, Check, Cloud, HandCoins, Scale, Server, ShieldCheck } from 'lucide-react';
import { formatUsd, PRICING_FACTS } from './copy/pricing-facts';
import type { MarketingLang, PricingCell, PricingCopy } from './copy/types';
import { isolateLatin } from './site/isolate-latin';
import { Eyebrow, invertedOutlineButton, outlineButton, primaryButton } from './site/primitives';

const finePrintIcons = [HandCoins, Scale, ShieldCheck];

/** Arabic headings keep normal tracking and a taller line: tight tracking breaks up joined letters. */
const arabicHeading = 'rtl:leading-relaxed rtl:tracking-normal';
const arrow = 'size-4 rtl:rotate-180';

function CellValue({ value, includedLabel, lang }: { value: PricingCell; includedLabel: string; lang: MarketingLang }) {
  if (value === true) {
    return <Check role="img" aria-label={includedLabel} className="mx-auto block size-4 text-primary" />;
  }
  return <span className="block text-center text-muted-foreground text-xs leading-snug">{isolateLatin(value, lang)}</span>;
}

function PlanPoints({ points, lang }: { points: PricingCopy['cloud']['points']; lang: MarketingLang }) {
  return (
    <ul className="mt-6 space-y-3 text-sm">
      {points.map((item) => (
        <li key={typeof item === 'string' ? item : item.href} className="flex items-start gap-2.5">
          <Check className="mt-0.5 size-4 shrink-0 text-primary" />
          {typeof item === 'string' ? (
            <span>{isolateLatin(item, lang)}</span>
          ) : (
            <a className="underline underline-offset-4" href={item.href}>
              {isolateLatin(item.label, lang)}
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}

/** A price in its own left-to-right run, so `$0` reads the same inside Arabic. */
function Price({ amount }: { amount: number }) {
  return (
    <p className="mt-4 font-semibold text-4xl tracking-tight">
      <bdi dir="ltr">{formatUsd(amount)}</bdi>
    </p>
  );
}

/**
 * The pricing page's sections, in either marketing language: `/pricing` and
 * `/ar/pricing` render this with their own copy module and shell, so the two
 * share one layout and the prices in `pricing-facts.ts`.
 */
export function PricingView({ copy, lang }: { copy: PricingCopy; lang: MarketingLang }) {
  const t = (text: string) => isolateLatin(text, lang);
  return (
    <>
      {/* Header */}
      <section className="border-border border-b">
        <div className="mx-auto max-w-3xl px-6 py-20 text-center">
          <div className="flex justify-center">
            <Eyebrow>{copy.header.eyebrow}</Eyebrow>
          </div>
          <h1 className={`mt-4 text-balance font-semibold text-4xl tracking-tight sm:text-5xl ${arabicHeading}`}>{copy.header.title}</h1>
          <p className="mx-auto mt-4 max-w-2xl text-balance text-lg text-muted-foreground leading-relaxed">{t(copy.header.body)}</p>
        </div>
      </section>

      {/* Plans */}
      <section className="mx-auto grid max-w-4xl grid-cols-1 gap-6 px-6 py-16 sm:grid-cols-2">
        <div className="flex flex-col rounded-xl border border-primary/30 bg-card p-8 shadow-lg shadow-black/[0.06] ring-1 ring-primary/20">
          <div className="flex items-center justify-between gap-3">
            <h2 className="flex items-center gap-2 font-semibold text-lg">
              <Cloud className="size-5 text-primary" /> {copy.cloud.name}
            </h2>
            <span className="rounded-full bg-primary px-2.5 py-0.5 font-medium text-primary-foreground text-xs">{copy.cloud.badge}</span>
          </div>
          <Price amount={PRICING_FACTS.priceUsd.cloud} />
          <p className="mt-1 text-muted-foreground text-sm">{copy.cloud.priceNote}</p>
          <PlanPoints points={copy.cloud.points} lang={lang} />
          <a className={`${primaryButton} mt-7`} href={copy.cloud.cta.href}>
            {copy.cloud.cta.label} <ArrowRight className={arrow} />
          </a>
          <p className="mt-3 text-center text-muted-foreground text-xs">{copy.cloud.footnote}</p>
        </div>
        <div className="flex flex-col rounded-xl border border-border bg-card p-8">
          <h2 className="flex items-center gap-2 font-semibold text-lg">
            <Server className="size-5 text-primary" /> {copy.selfHosted.name}
          </h2>
          <Price amount={PRICING_FACTS.priceUsd.selfHosted} />
          <p className="mt-1 text-muted-foreground text-sm">{t(copy.selfHosted.priceNote)}</p>
          <PlanPoints points={copy.selfHosted.points} lang={lang} />
          <a className={`${outlineButton} mt-4`} href={copy.selfHosted.cta.href}>
            {copy.selfHosted.cta.label} <ArrowRight className={arrow} />
          </a>
        </div>
      </section>

      {/* Feature comparison */}
      <section className="border-border border-y bg-card/40">
        <div className="mx-auto max-w-4xl px-6 py-20">
          <div className="flex flex-col items-center text-center">
            <Eyebrow>{copy.included.eyebrow}</Eyebrow>
            <h2 className={`mt-4 font-semibold text-3xl tracking-tight ${arabicHeading}`}>{copy.included.title}</h2>
            {/* One lead sentence, then the availability notes as a short list rather than one dense paragraph (P3-MKT-007). */}
            <p className="mx-auto mt-3 max-w-xl text-muted-foreground">{copy.included.lead}</p>
            <ul className="mx-auto mt-4 grid max-w-xl list-disc gap-1.5 ps-5 text-start text-muted-foreground text-sm leading-relaxed">
              {copy.included.notes.map((note) => (
                <li key={note}>{t(note)}</li>
              ))}
            </ul>
          </div>
          {/* A real table (plans as column headers, features as row headers), styled
              as the grid it replaced. Fixed layout shares one set of column widths
              across rows and lets long cells wrap, so it fits a phone without
              scrolling. The first and
              last cells carry the row's side padding; the gap is split between
              neighbours. In Arabic the columns mirror with the page direction. */}
          <div className="mt-12 overflow-hidden rounded-xl border border-border bg-card shadow-xs">
            <table className="w-full table-fixed border-collapse text-sm">
              <caption className="sr-only">{copy.included.title}</caption>
              {/* Widths include each cell's padding. From sm up they give the old
                  grid's 1.6 : 1 : 1 text widths. On a phone the padding is a little
                  tighter and the feature column a little wider, so the longest words
                  (OpenAI/OpenRouter, Infrastructure) fit whole instead of breaking. */}
              <colgroup>
                <col className="w-[46%] sm:w-[44%]" />
                <col className="w-[24%] sm:w-[27%]" />
                <col className="w-[30%] sm:w-[29%]" />
              </colgroup>
              <thead>
                <tr className="border-border border-b bg-muted/40 font-medium">
                  <td className="py-3 ps-4 pe-1.5 sm:ps-6 sm:pe-2" />
                  <th scope="col" className="px-1.5 py-3 text-center font-medium sm:px-2">
                    {copy.cloud.name}
                  </th>
                  <th scope="col" className="py-3 ps-1.5 pe-4 text-center font-medium sm:ps-2 sm:pe-6">
                    {copy.selfHosted.name}
                  </th>
                </tr>
              </thead>
              {copy.included.groups.map((group) => (
                <tbody key={group.title} className="group">
                  <tr className="border-border border-b bg-muted/20">
                    <th
                      scope="rowgroup"
                      colSpan={3}
                      className="px-4 py-2 text-start font-medium text-muted-foreground text-xs uppercase tracking-wider sm:px-6 rtl:tracking-normal"
                    >
                      {t(group.title)}
                    </th>
                  </tr>
                  {group.rows.map((row) => (
                    <tr key={row.label} className="border-border border-b group-last:last:border-b-0">
                      <th scope="row" className="py-3.5 ps-4 pe-1.5 text-start align-middle font-normal sm:ps-6 sm:pe-2">
                        {t(row.label)}
                      </th>
                      <td className="px-1.5 py-3.5 align-middle sm:px-2">
                        <CellValue value={row.cloud} includedLabel={copy.included.includedLabel} lang={lang} />
                      </td>
                      <td className="py-3.5 ps-1.5 pe-4 align-middle sm:ps-2 sm:pe-6">
                        <CellValue value={row.self} includedLabel={copy.included.includedLabel} lang={lang} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        </div>
      </section>

      {/* Beta transparency */}
      <section className="mx-auto max-w-6xl px-6 py-20">
        <div className="max-w-2xl">
          <Eyebrow>{copy.finePrint.eyebrow}</Eyebrow>
          <h2 className={`mt-4 font-semibold text-3xl tracking-tight ${arabicHeading}`}>{copy.finePrint.title}</h2>
        </div>
        <div className="mt-10 grid grid-cols-1 gap-5 sm:grid-cols-3">
          {copy.finePrint.items.map((item, index) => {
            const Icon = finePrintIcons[index] ?? ShieldCheck;
            return (
              <div key={item.title} className="rounded-xl border border-border bg-card p-6">
                <span className="grid size-10 place-items-center rounded-lg border border-border bg-background text-primary">
                  <Icon className="size-5" />
                </span>
                <h3 className="mt-4 font-semibold">{item.title}</h3>
                <p className="mt-1.5 text-muted-foreground text-sm leading-relaxed">{t(item.body)}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* FAQ */}
      <section className="mx-auto max-w-3xl px-6 pb-20" id="faq">
        <div className="flex flex-col items-center text-center">
          <Eyebrow>{copy.faq.eyebrow}</Eyebrow>
          <h2 className={`mt-4 font-semibold text-3xl tracking-tight sm:text-4xl ${arabicHeading}`}>{copy.faq.title}</h2>
        </div>
        <div className="mt-12 divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {copy.faq.items.map((item) => (
            <details key={item.q} className="group px-6 py-1 open:bg-muted/30">
              <summary className="flex list-none items-center justify-between gap-4 py-4 font-medium">
                <span>{t(item.q)}</span>
                <span className="grid size-6 shrink-0 place-items-center rounded-full border border-border text-muted-foreground transition-transform group-open:rotate-45">
                  +
                </span>
              </summary>
              <p className="pb-4 text-muted-foreground text-sm leading-relaxed">{t(item.a)}</p>
              {item.link && (
                <a
                  className="-mt-2 mb-2 inline-flex min-h-11 items-center gap-2 font-medium text-primary text-sm underline-offset-4 hover:underline"
                  href={item.link.href}
                >
                  {item.link.label} <ArrowRight aria-hidden="true" className={`${arrow} shrink-0`} />
                </a>
              )}
            </details>
          ))}
        </div>
      </section>

      {/* Final CTA */}
      <section className="mx-auto max-w-5xl px-6 pb-24">
        <div className="relative overflow-hidden rounded-2xl border border-border bg-foreground px-8 py-14 text-center text-background">
          <div
            className="pointer-events-none absolute inset-0 opacity-[0.12]"
            style={{ backgroundImage: 'radial-gradient(var(--background) 1px, transparent 1px)', backgroundSize: '22px 22px' }}
            aria-hidden="true"
          />
          <div className="relative">
            <h2 className={`font-semibold text-3xl tracking-tight ${arabicHeading}`}>{copy.finalCta.title}</h2>
            <p className="mx-auto mt-3 max-w-xl text-background/75">{copy.finalCta.body}</p>
            <div className="mt-7 flex flex-wrap justify-center gap-3">
              <a className={primaryButton} href={copy.finalCta.primary.href}>
                {copy.finalCta.primary.label} <ArrowRight className={arrow} />
              </a>
              <a className={invertedOutlineButton} href={copy.finalCta.secondary.href}>
                {copy.finalCta.secondary.label}
              </a>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
