import { ArrowRight, Check } from 'lucide-react';
import { isRollingOut } from './copy/availability';
import type { CloudCopy, MarketingLang } from './copy/types';
import { BuyerDetails } from './site/buyer-details';
import { isolateLatin } from './site/isolate-latin';
import { Eyebrow, outlineButton, primaryButton } from './site/primitives';

/** Arabic headings keep normal tracking and a taller line: tight tracking breaks up joined letters. */
const arabicHeading = 'rtl:leading-relaxed rtl:tracking-normal';

/**
 * The Nibleaf Cloud page's sections, in either marketing language: `/cloud`
 * and `/ar/cloud` render this with their own copy and shell. It omits
 * capabilities that are still rolling out or depend on how a deployment is configured.
 */
export function CloudView({ copy, lang }: { copy: CloudCopy; lang: MarketingLang }) {
  const t = (text: string) => isolateLatin(text, lang);
  return (
    <>
      <section className="border-border border-b bg-primary/5">
        <div className="mx-auto max-w-4xl px-5 py-16 sm:px-6 sm:py-24">
          <Eyebrow>{copy.header.eyebrow}</Eyebrow>
          <h1 className={`mt-4 text-balance font-semibold text-4xl leading-tight tracking-tight sm:text-5xl ${arabicHeading}`}>
            {t(copy.header.title)}
          </h1>
          <p className="mt-5 max-w-[72ch] text-foreground/80 text-lg leading-8">{t(copy.header.body)}</p>
          <div className="mt-8 flex flex-wrap gap-3">
            <a className={primaryButton} href={copy.header.primaryCta.href}>
              {copy.header.primaryCta.label} <ArrowRight aria-hidden="true" className="size-4 rtl:rotate-180" />
            </a>
            <a className={outlineButton} href={copy.header.secondaryCta.href}>
              {copy.header.secondaryCta.label}
            </a>
          </div>
        </div>
      </section>
      <section className="mx-auto max-w-6xl px-5 py-16 sm:px-6 sm:py-24">
        <Eyebrow>{copy.included.eyebrow}</Eyebrow>
        <h2 className={`mt-3 font-semibold text-3xl leading-snug ${arabicHeading}`}>{t(copy.included.title)}</h2>
        <div className="mt-10 grid gap-8 sm:grid-cols-2 lg:grid-cols-3">
          {copy.included.items
            // Capabilities still rolling out stay off this Cloud page until they are live there.
            .filter((item) => !item.deploymentDependent && (!item.availability || !isRollingOut(item.availability)))
            .map((item) => (
              <div key={item.title}>
                <h3 className="flex items-center gap-2 font-semibold">
                  <Check aria-hidden="true" className="size-4 text-primary" />
                  <span>{t(item.title)}</span>
                </h3>
                <p className="mt-3 text-muted-foreground text-sm leading-7">{t(item.body)}</p>
              </div>
            ))}
        </div>
        <div className="mt-16">
          <BuyerDetails copy={copy.buyer} lang={lang} />
        </div>
        <div className="mt-12 rounded-xl border border-border bg-card p-6">
          <h2 className={`font-semibold text-2xl ${arabicHeading}`}>{t(copy.selfHost.title)}</h2>
          <p className="mt-3 text-muted-foreground leading-7">{t(copy.selfHost.body)}</p>
          <a className={`${outlineButton} mt-6`} href={copy.selfHost.cta.href}>
            {copy.selfHost.cta.label}
          </a>
        </div>
      </section>
    </>
  );
}
