import type { ReactNode } from 'react';
import type { MarketingLang } from '../copy/types';
import { isolateLatin } from './isolate-latin';

export const codeBlock = 'overflow-x-auto rounded-lg bg-muted p-4 text-start font-mono text-sm leading-7';

/** A sentence with file names or syntax in backticks, each kept left to right. */
export function codeText(text: string, lang: MarketingLang): ReactNode {
  return text.split('`').map((part, index) =>
    index % 2 === 1 ? (
      <code key={part} dir="ltr" className="whitespace-nowrap font-mono text-[0.9em]">
        {part}
      </code>
    ) : (
      <span key={part}>{isolateLatin(part, lang)}</span>
    ),
  );
}
