import { ArrowRight, BookOpen, Globe, type LucideIcon, Server, Unlock } from 'lucide-react';
import type { AboutCopy, AboutValueKey, MarketingLang } from './copy/types';
import { isolateLatin } from './site/isolate-latin';
import { Eyebrow, iconTile, invertedOutlineButton, primaryButton } from './site/primitives';

const VALUES: { key: AboutValueKey; icon: LucideIcon }[] = [
  { key: 'source', icon: Unlock },
  { key: 'content', icon: BookOpen },
  { key: 'languages', icon: Globe },
  { key: 'cloud', icon: Server },
];

/** Arabic headings keep normal tracking and a taller line: tight tracking breaks up joined letters. */
const arabicHeading = 'rtl:leading-relaxed rtl:tracking-normal';
const sectionHeading = `font-semibold text-3xl tracking-tight ${arabicHeading}`;

/**
 * The About page's sections, in either marketing language: `/about` and
 * `/ar/about` render this with their own copy and shell.
 */
export function AboutView({ copy, lang }: { copy: AboutCopy; lang: MarketingLang }) {
  const t = (text: string) => isolateLatin(text, lang);
  return (
    <>
      {/* Header */}
      <section className="border-border border-b">
        <div className="mx-auto max-w-3xl px-6 py-20 text-center">
          <div className="flex justify-center">
            <Eyebrow>{copy.header.eyebrow}</Eyebrow>
          </div>
          <h1 className={`mt-4 text-balance font-semibold text-4xl tracking-tight sm:text-5xl ${arabicHeading}`}>{t(copy.header.title)}</h1>
          <p className="mx-auto mt-4 max-w-2xl text-balance text-lg text-muted-foreground leading-relaxed">{t(copy.header.body)}</p>
        </div>
      </section>

      {/* Mission */}
      <section className="mx-auto max-w-3xl px-6 py-20">
        <h2 className={sectionHeading}>{t(copy.mission.title)}</h2>
        <div className="mt-6 space-y-5 text-lg text-muted-foreground leading-relaxed">
          {copy.mission.paragraphs.map((paragraph) => (
            <p key={paragraph}>{t(paragraph)}</p>
          ))}
        </div>
      </section>

      {/* Values */}
      <section className="border-border border-y bg-card/40">
        <div className="mx-auto max-w-6xl px-6 py-20">
          <h2 className={sectionHeading}>{t(copy.values.title)}</h2>
          <div className="mt-10 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {VALUES.map(({ key, icon: Icon }) => (
              <div key={key} className="rounded-xl border border-border bg-background p-6">
                <span className={`${iconTile} size-11`}>
                  <Icon aria-hidden="true" className="size-5" />
                </span>
                <h3 className="mt-4 font-semibold text-lg">{t(copy.values.items[key].title)}</h3>
                <p className="mt-1.5 text-muted-foreground text-sm leading-relaxed">{t(copy.values.items[key].body)}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Stack */}
      <section className="mx-auto max-w-3xl px-6 py-20">
        <h2 className={sectionHeading}>{t(copy.stack.title)}</h2>
        {copy.stack.paragraphs.map((paragraph) => (
          <p key={paragraph} className="mt-4 text-lg text-muted-foreground leading-relaxed">
            {t(paragraph)}
          </p>
        ))}
      </section>

      {/* CTA */}
      <section className="mx-auto max-w-5xl px-6 pb-24">
        <div className="relative overflow-hidden rounded-2xl border border-border bg-foreground px-8 py-14 text-center text-background">
          <div
            className="pointer-events-none absolute inset-0 opacity-[0.12]"
            style={{ backgroundImage: 'radial-gradient(var(--background) 1px, transparent 1px)', backgroundSize: '22px 22px' }}
            aria-hidden="true"
          />
          <div className="relative">
            <h2 className={sectionHeading}>{t(copy.finalCta.title)}</h2>
            <p className="mx-auto mt-3 max-w-xl text-background/75">{t(copy.finalCta.body)}</p>
            <div className="mt-7 flex flex-wrap justify-center gap-3">
              <a className={`${primaryButton} group`} href={copy.finalCta.primary.href}>
                {copy.finalCta.primary.label}
                <ArrowRight
                  aria-hidden="true"
                  className="size-4 transition-transform group-hover:translate-x-0.5 rtl:rotate-180 rtl:group-hover:-translate-x-0.5"
                />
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
