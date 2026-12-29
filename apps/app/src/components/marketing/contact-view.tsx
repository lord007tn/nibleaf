import { AlertTriangle, ArrowRight, BookOpenCheck, LifeBuoy, LockKeyhole, type LucideIcon, ShieldCheck } from 'lucide-react';
import { CONTACT_ADDRESSES, CONTACT_KEYS, type ContactKey } from './copy/contact-addresses';
import type { ContactCopy, MarketingLang } from './copy/types';
import { isolateLatin } from './site/isolate-latin';
import { Eyebrow, iconTile, primaryButton } from './site/primitives';

const icons: Record<ContactKey, LucideIcon> = { support: LifeBuoy, privacy: LockKeyhole, security: ShieldCheck, abuse: AlertTriangle };

/** Arabic headings keep normal tracking and a taller line: tight tracking breaks up joined letters. */
const arabicHeading = 'rtl:leading-relaxed rtl:tracking-normal';
const arrow = 'size-4 rtl:rotate-180';

/**
 * The contact page's sections, in either marketing language:
 * `/contact` and `/ar/contact` render this with their own copy and shell.
 */
export function ContactView({ copy, lang }: { copy: ContactCopy; lang: MarketingLang }) {
  const t = (text: string) => isolateLatin(text, lang);
  return (
    <>
      <section className="border-border border-b">
        <div className="mx-auto max-w-3xl px-6 py-20 text-center">
          <div className="flex justify-center">
            <Eyebrow>{copy.header.eyebrow}</Eyebrow>
          </div>
          <h1 className={`mt-4 text-balance font-semibold text-4xl tracking-tight sm:text-5xl ${arabicHeading}`}>{t(copy.header.title)}</h1>
          <p className="mx-auto mt-4 max-w-2xl text-balance text-lg text-muted-foreground leading-relaxed">{t(copy.header.body)}</p>
        </div>
      </section>

      <section className="mx-auto max-w-5xl px-6 py-20" aria-labelledby="contact-options">
        <h2 className={`font-semibold text-3xl tracking-tight ${arabicHeading}`} id="contact-options">
          {copy.options.title}
        </h2>
        <div className="mt-8 grid grid-cols-1 gap-5 md:grid-cols-2">
          {CONTACT_KEYS.map((key) => {
            const Icon = icons[key];
            const item = copy.options.items[key];
            return (
              <article className="rounded-xl border border-border bg-card p-6" key={key}>
                <span className={`${iconTile} size-11`}>
                  <Icon aria-hidden="true" className="size-5" />
                </span>
                <h3 className="mt-4 font-semibold text-lg">{t(item.title)}</h3>
                <p className="mt-2 text-muted-foreground text-sm leading-relaxed">{t(item.body)}</p>
                <a
                  className="mt-4 inline-flex items-center gap-1.5 font-medium text-primary text-sm hover:underline"
                  href={`mailto:${CONTACT_ADDRESSES[key]}`}
                >
                  {item.linkLabel}
                  <ArrowRight aria-hidden="true" className={arrow} />
                </a>
              </article>
            );
          })}
        </div>
      </section>

      <section className="border-border border-y bg-card/40">
        <div className="mx-auto grid max-w-5xl grid-cols-1 gap-10 px-6 py-20 md:grid-cols-2">
          <div>
            <h2 className={`font-semibold text-2xl tracking-tight ${arabicHeading}`}>{copy.context.title}</h2>
            {copy.context.paragraphs.map((paragraph) => (
              <p className="mt-4 text-muted-foreground leading-relaxed" key={paragraph}>
                {t(paragraph)}
              </p>
            ))}
          </div>
          <div>
            <h2 className={`font-semibold text-2xl tracking-tight ${arabicHeading}`}>{copy.corrections.title}</h2>
            {copy.corrections.paragraphs.map((paragraph) => (
              <p className="mt-4 text-muted-foreground leading-relaxed" key={paragraph}>
                {t(paragraph)}
              </p>
            ))}
            <a
              className="mt-5 inline-flex items-center gap-2 font-medium text-primary hover:underline"
              href={`mailto:${CONTACT_ADDRESSES.support}?subject=${encodeURIComponent(copy.corrections.emailSubject)}`}
            >
              <BookOpenCheck aria-hidden="true" className="size-4" />
              {copy.corrections.linkLabel}
            </a>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-4xl px-6 py-20 text-center">
        <h2 className={`font-semibold text-3xl tracking-tight ${arabicHeading}`}>{t(copy.selfHosting.title)}</h2>
        <p className="mx-auto mt-4 max-w-2xl text-muted-foreground leading-relaxed">{t(copy.selfHosting.body)}</p>
        <a className={`${primaryButton} mt-7`} href={copy.selfHosting.cta.href}>
          {copy.selfHosting.cta.label} <ArrowRight aria-hidden="true" className={arrow} />
        </a>
      </section>
    </>
  );
}
