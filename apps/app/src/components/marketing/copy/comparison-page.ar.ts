import { 'marketing.alternatives.other' as otherAlternatives } from '@nibleaf/i18n/messages';
import { ALTERNATIVES_CHECKED_ON, checkedOn } from '@/lib/comparison-facts';
import { PRICING_FACTS } from './pricing-facts';
import type { ComparisonPageCopy } from './types';

const { selfHostedRelease: release } = PRICING_FACTS;

// Terms follow docs/ARABIC_GLOSSARY.md, pricing.ar.ts and the Arabic platform
// comparison (`marketing_arabicseo_*`): «المرحلة التجريبية», «اسأل المساعد»,
// «الاستضافة الذاتية», «متوفر / جزئي / غير متوفر».
export const comparisonPageAr: ComparisonPageCopy = {
  hero: {
    compareEyebrow: 'مقارنة',
    disclosure: (asOf) =>
      `الإفصاح: نحن نبني Nibleaf، لذلك لنا مصلحة تجارية واضحة. راجعنا كل سعر على صفحة الأسعار الرسمية في ${asOf}، ووضعنا رابطًا إلى مصدره. ونذكر بوضوح ما لا يقدّمه Nibleaf بعد.`,
    availability: [
      'ما زال ',
      { label: 'Nibleaf Cloud', href: 'https://docs.nibleaf.com/ar/getting-started/cloud' },
      ' في المرحلة التجريبية. يتوفر ',
      { label: '«اسأل المساعد»', href: 'https://docs.nibleaf.com/ar/self-hosting/search-ai' },
      ' واتصال الموقع عبر OpenAI أو OpenRouter و',
      { label: 'MCP للدعم', href: 'https://docs.nibleaf.com/ar/self-hosting/mcp' },
      ' ورؤى أصحاب الوثائق على Nibleaf Cloud وفي ',
      { label: `الإصدار ${release} للاستضافة الذاتية`, href: 'https://docs.nibleaf.com/ar/getting-started/self-hosted' },
      '. وتحتاج الخدمات الاختيارية إلى إعداد من مشغّل الخادم. اقرأ ',
      { label: 'حدود الإصدار', href: '/blog/nibleaf-august-2026-source-release-ar' },
      ' و',
      { label: 'دليل سير عمل التكاملات', href: '/blog/nibleaf-integrations-ar' },
      ' قبل أن تختار. تعرّف على كيفية ',
      { label: 'استيراد التوثيق', href: 'https://docs.nibleaf.com/ar/use-nibleaf/migration' },
      '، ',
      { label: 'والمزامنة مع GitHub', href: 'https://docs.nibleaf.com/ar/use-nibleaf/git-authoring' },
      '، و',
      { label: 'الكتابة بالعربية من اليمين إلى اليسار', href: 'https://docs.nibleaf.com/ar/use-nibleaf/arabic-rtl' },
      '.',
    ],
  },
  images: {
    editor: {
      alt: 'محرّر Nibleaf وفيه صفحة عربية مفتوحة وقائمة كتل مثل النص والعناوين والقوائم. ويعرض الشريط الجانبي الصفحات الإنجليزية والعربية.',
      caption: 'محرّر Nibleaf، وفيه صفحات تجريبية بالعربية والإنجليزية.',
    },
    search: {
      alt: 'نافذة البحث في موقع وثائق لكلمة «دفتر»، تعرض كل صفحة مطابقة والأقسام المطابقة تحتها.',
      caption: 'البحث في موقع منشور عبر Nibleaf، وفيه صفحات تجريبية.',
    },
    reader: {
      alt: 'صفحة وثائق عربية منشورة عبر Nibleaf من اليمين إلى اليسار، وقائمة الصفحات على اليمين وعناوين الصفحة على اليسار.',
      caption: 'صفحة تجريبية منشورة عبر Nibleaf.',
    },
  },
  migration: {
    title: (competitor) => `الانتقال من ${competitor} إلى Nibleaf`,
    outcomes: { moves: 'ما يُنقل', changes: 'ما يتغيّر', lost: 'ما يُفقد' },
    guide: 'قبل الاستيراد، اقرأ ',
  },
  guide: {
    label: 'مقارنة ذات صلة',
    text: [
      'تريد مقارنة المنتجين المستضافين مباشرةً؟ اقرأ ',
      { label: 'دليل GitBook مقابل Mintlify الموثّق بالمصادر', href: '/blog/gitbook-vs-mintlify', hrefLang: 'en' },
      ' (بالإنجليزية).',
    ],
  },
  alternatives: {
    navLabel: otherAlternatives({}, { locale: 'ar' }),
    ourProduct: 'منتجنا',
    checked: `راجعنا بيانات جدول المقارنة في ${checkedOn('ar', ALTERNATIVES_CHECKED_ON)}.`,
    title: (name) => `مقارنة خمسة بدائل لـ ${name}`,
    link: (name) => `بدائل ${name}`,
    bestFor: 'يناسب:',
    unverified: 'لم نتحقق منه',
    fields: {
      editor: 'المحرّر',
      git: 'سير عمل Git',
      hosting: 'الاستضافة',
      license: 'الترخيص أو إتاحة المصدر',
      domains: 'النطاقات المخصّصة',
      price: 'أقل سعر',
    },
  },
  pricing: {
    eyebrow: 'الأسعار',
    compareTitle: (competitor) => `أسعار ${competitor} مقابل Nibleaf`,
    alternativesTitle: (competitor) => `تكلفة ${competitor} مقارنةً بـ Nibleaf`,
    lead: (asOf) => `الأرقام التالية من صفحات الأسعار الرسمية في ${asOf}. راجع المصدر المرتبط دائمًا لمعرفة الأرقام الحالية.`,
    caption: (product, asOf) => `خطط ${product} وأسعارها في ${asOf}`,
    columns: { plan: 'الخطة', price: 'السعر', includes: 'ما تحصل عليه' },
    source: { before: 'المصدر: ', after: (asOf) => `، في ${asOf}.` },
  },
  features: {
    eyebrow: 'جدول الميزات',
    title: (competitor) => `Nibleaf مقابل ${competitor}، ميزةً بميزة`,
    caption: (competitor) => `مقارنة ميزات Nibleaf و${competitor}`,
    column: 'الميزة',
    values: { yes: 'متوفر', no: 'غير متوفر', partial: 'جزئي', planned: 'ليس بعد', unknown: '—' },
    legend: [
      'تشير «ليس بعد» إلى نقص موثّق لم نلتزم بموعد لتوفيره. راجع ',
      { label: 'دليل الاستضافة الذاتية', href: '/ar/self-hosting' },
      ' الحالي. وتعني «—» أن صفحة أسعار المنافس لا تذكر توفّر الميزة ولا غيابها، فراجع توثيقه.',
    ],
    referencesTitle: 'مراجع الميزات',
    exportsLink: { label: 'التصدير في Nibleaf', href: 'https://docs.nibleaf.com/ar/use-nibleaf/exports' },
    sources: {
      editor: 'المحرّر',
      languages: 'اللغات',
      headless: 'الواجهة المخصّصة (headless)',
      staticExport: 'التصدير الثابت في Enterprise',
      analytics: 'التحليلات في Pro وEnterprise',
      gitlab: 'GitLab',
      bitbucket: 'Bitbucket Cloud',
      multiRepo: 'المستودعات المتعددة في Enterprise',
      selfHosting: 'الاستضافة الذاتية في Enterprise (صفحة الأسعار)',
      plans: 'الخطط والإمكانات',
      rtl: 'النص من اليمين إلى اليسار في GitBook (تحقّقنا منه في 1 يناير 2027)',
      renderer: 'عارض المواقع المنشورة',
      documentation: 'التوثيق',
      internationalization: 'التدويل',
    },
  },
  choosing: {
    eyebrow: 'الاختيار',
    title: 'أيهما تختار؟',
    lead: 'كلاهما خيار سليم، والقرار يعتمد على ما يحتاج إليه فريقك اليوم.',
  },
  verdict: { eyebrow: 'رأينا', title: 'الخلاصة بوضوح' },
  faq: { eyebrow: 'أسئلة شائعة', title: 'الأسئلة الأكثر تكرارًا' },
  finalCta: {
    title: 'جرّب Nibleaf بنفسك',
    body: 'ابدأ مجانًا على Nibleaf Cloud بلا بطاقة دفع، أو راجع قائمة التحقق من التشغيل قبل الاستضافة الذاتية.',
    primary: { label: 'أنشئ حسابًا مجانيًا', href: '/sign-up' },
    secondary: { label: 'دليل الاستضافة الذاتية', href: '/ar/self-hosting' },
  },
};
