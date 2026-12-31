import { ArrowRight } from 'lucide-react';
import type { BuyerDetails as BuyerDetailsCopy, MarketingLang } from '../copy/types';
import { isolateLatin } from './isolate-latin';

/** What to know before choosing Cloud or self-hosting, as short titled answers. */
export function BuyerDetails({ copy, lang }: { copy: BuyerDetailsCopy; lang: MarketingLang }) {
  const t = (text: string) => isolateLatin(text, lang);
  return (
    <>
      <h2 className="font-semibold text-3xl leading-snug tracking-tight rtl:leading-relaxed rtl:tracking-normal">{t(copy.title)}</h2>
      <div className="mt-8 grid gap-x-10 gap-y-8 sm:grid-cols-2">
        {copy.items.map((item) => (
          <div key={item.title}>
            <h3 className="font-semibold text-lg">{t(item.title)}</h3>
            <p className="mt-2 text-muted-foreground text-sm leading-7">{t(item.body)}</p>
            {item.link && (
              <a
                className="inline-flex min-h-11 items-center gap-2 py-2 font-medium text-primary text-sm underline-offset-4 hover:underline"
                href={item.link.href}
              >
                {item.link.label} <ArrowRight aria-hidden="true" className="size-4 shrink-0 rtl:rotate-180" />
              </a>
            )}
          </div>
        ))}
      </div>
    </>
  );
}
