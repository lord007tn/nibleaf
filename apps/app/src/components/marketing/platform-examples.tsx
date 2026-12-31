import type { MarketingLang } from './copy/types';

export const DIRECTION_EXAMPLE = `<div dir="rtl">

شغّل \`docker compose up -d\` باستخدام Docker Engine وDocker Compose 2.23.1 أو أحدث.

</div>`;

// What LanguageFallbackNotice renders, without its classes and isolation tags.
export const FALLBACK_EXAMPLE = `<article lang="en" dir="ltr">
  <div role="note" lang="ar" dir="rtl">
    <p>
      هذه الصفحة غير متوفرة باللغة العربية بعد، لذا تقرأ نسختها باللغة الإنجليزية.
    </p>
    <a href="/getting-started" hreflang="en">
      تصفّح الموقع باللغة الإنجليزية (English)
    </a>
  </div>
  <h1>Getting started</h1>
</article>`;

const copy = {
  en: {
    heading: 'Two examples from Nibleaf',
    direction: {
      title: 'Set the direction of a mixed paragraph',
      body: (
        <>
          Nibleaf follows the script most words use, so this Arabic paragraph with mostly English names needs <code dir="ltr">dir="rtl"</code>, and
          its inline code still reads left to right.
        </>
      ),
    },
    fallback: {
      title: 'What a reader sees when a page has no translation',
      body: 'When a page exists in English, the default language, but not in Arabic, the Arabic site shows the English page with this notice at the top (HTML shortened).',
    },
  },
  ar: {
    heading: 'مثالان من Nibleaf',
    direction: {
      title: 'ضبط اتجاه فقرة مختلطة',
      body: (
        <>
          يتبع Nibleaf الكتابة التي تستخدمها معظم الكلمات، لذا تحتاج هذه الفقرة العربية التي يغلب عليها أسماء إنجليزية إلى{' '}
          <code dir="ltr">dir="rtl"</code>، وتبقى الشيفرة المضمّنة فيها من اليسار إلى اليمين.
        </>
      ),
    },
    fallback: {
      title: 'ما يراه القارئ عندما لا توجد ترجمة للصفحة',
      body: 'عندما تتوفر الصفحة بالإنجليزية، وهي اللغة الافتراضية، ولا تتوفر بالعربية، يعرض الموقع العربي الصفحة الإنجليزية وفي أعلاها هذا الإشعار (HTML مختصر).',
    },
  },
};

/** Each line is laid out by its own script and wraps, so an Arabic line never starts out of view on a phone. */
function CodeExample({ children }: { children: string }) {
  return (
    <pre
      className="mt-4 whitespace-pre-wrap rounded-xl border border-border bg-card p-5 text-left font-mono text-sm leading-7 wrap-anywhere"
      dir="ltr"
    >
      <code className="[unicode-bidi:plaintext]">{children}</code>
    </pre>
  );
}

/** Worked examples shared by both editions of the documentation platforms guide. */
export function PlatformExamples({ lang }: { lang: MarketingLang }) {
  const t = copy[lang];
  return (
    <section className="mx-auto max-w-4xl px-6 pb-16">
      <h2 className="font-semibold text-3xl tracking-tight rtl:tracking-normal">{t.heading}</h2>
      <h3 className="mt-8 font-semibold text-xl">{t.direction.title}</h3>
      <p className="mt-3 text-muted-foreground leading-8">{t.direction.body}</p>
      <CodeExample>{DIRECTION_EXAMPLE}</CodeExample>
      <h3 className="mt-10 font-semibold text-xl">{t.fallback.title}</h3>
      <p className="mt-3 text-muted-foreground leading-8">{t.fallback.body}</p>
      <CodeExample>{FALLBACK_EXAMPLE}</CodeExample>
    </section>
  );
}
