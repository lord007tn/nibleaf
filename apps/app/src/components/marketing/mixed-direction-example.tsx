import type { MarketingLang } from './copy/types';
import { codeBlock } from './site/code-text';

const COPY = {
  en: {
    title: 'Arabic text with code',
    note: 'In this passage from our installation guide, the Arabic sentence runs right to left, while each command and the code block stay left to right.',
  },
  ar: {
    title: 'نص عربي مع شيفرة',
    note: 'في هذا المقطع من دليل التثبيت، تُقرأ الجملة العربية من اليمين إلى اليسار، ويبقى كل أمر وكتلة الشيفرة من اليسار إلى اليمين.',
  },
};

const COMMANDS = `uname -m
docker --version
docker compose version
curl --version
openssl version
`;

/**
 * A passage of the Arabic installation guide with the markup the published
 * reader gives it. `arabic-comparison.test.tsx` renders the guide's own
 * Markdown through the reader and compares the text and every direction, so
 * marketing pages don't need to load the reader for it.
 */
export function MixedDirectionExample({ lang }: { lang: MarketingLang }) {
  const { title, note } = COPY[lang];
  return (
    <section className="mx-auto max-w-4xl px-6 pb-20" id="arabic-code">
      <h2 className="font-semibold text-3xl tracking-tight rtl:leading-relaxed rtl:tracking-normal">{title}</h2>
      <p className="mt-3 text-muted-foreground leading-relaxed">{note}</p>
      <div className="mt-6 rounded-xl border border-border bg-card p-5 leading-8" data-example="arabic-code" dir="rtl" lang="ar">
        <pre className={codeBlock} dir="ltr">
          <code dir="ltr">{COMMANDS}</code>
        </pre>
        <p className="mt-4" dir="auto">
          توقّع <code dir="ltr">x86_64</code> من <code dir="ltr">uname -m</code>. توقف إذا كانت معمارية خادم <bdi>Docker</bdi> غير مدعومة أو كانت أداة
          مطلوبة مفقودة.
        </p>
      </div>
    </section>
  );
}
