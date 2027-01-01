import { arabicCount } from './arabic-count';
import type { ShellCopy } from './types';

const STARS = { one: 'نجمة واحدة', two: 'نجمتان', few: 'نجوم', many: 'نجمة' };

// Every link target below exists today.
export const shellAr: ShellCopy = {
  skipToContent: 'انتقل إلى المحتوى',
  homeLabel: 'الصفحة الرئيسية لـ Nibleaf',
  primaryNavLabel: 'التنقل الرئيسي',
  nav: [
    { label: 'المزايا', href: '/ar#features' },
    { label: 'حالات الاستخدام', href: '/ar#use-cases' },
    { label: 'الأسعار', href: '/ar/pricing' },
    { label: 'الوثائق', href: 'https://docs.nibleaf.com/ar/getting-started/introduction', external: true },
    { label: 'الاستضافة الذاتية', href: '/ar/self-hosting' },
  ],
  login: { label: 'تسجيل الدخول', href: '/sign-in' },
  start: { label: 'ابدأ مجانًا', href: '/sign-up' },
  languageSwitch: { label: 'English', ariaLabel: 'Read this page in English', hrefLang: 'en' },
  theme: { darkMode: 'الوضع الداكن', toDark: 'التبديل إلى الوضع الداكن', toLight: 'التبديل إلى الوضع الفاتح' },
  menu: { open: 'افتح القائمة', close: 'أغلق القائمة', title: 'القائمة' },
  github: {
    label: 'GitHub',
    starsLabel: (count) => `${arabicCount(count, STARS)} على GitHub`,
  },
  footer: {
    tagline: 'منصة توثيق ومركز مساعدة مفتوحة المصدر، والعربية فيها لغة أساسية.',
    openSource: {
      badge: 'مفتوح المصدر · AGPL-3.0',
      heading: 'وثائق تملكها أنت.',
      body: 'اقرأ الشيفرة، أو شغّل Nibleaf على خوادمك، أو ابدأ على السحابة مجانًا خلال المرحلة التجريبية.',
    },
    columns: [
      {
        title: 'المنتج',
        links: [
          { label: 'المزايا', href: '/ar#features' },
          { label: 'Nibleaf Cloud', href: '/ar/cloud' },
          { label: 'الأسعار', href: '/ar/pricing' },
          { label: 'الاستضافة الذاتية', href: '/ar/self-hosting' },
          { label: 'الإصدارات', href: 'https://github.com/lord007tn/nibleaf/releases', external: true },
        ],
      },
      {
        title: 'حالات الاستخدام',
        links: [
          { label: 'فرق الدعم', href: '/ar/use-cases/support-teams' },
          { label: 'فرق المنتج', href: '/ar/use-cases/product-docs' },
          { label: 'المطورون', href: '/ar/use-cases/api-docs' },
        ],
      },
      {
        title: 'المقارنات',
        links: [
          { label: 'منصات التوثيق للفرق العربية', href: '/ar/documentation-platforms' },
          { label: 'مقابل Mintlify', href: '/ar/compare/nibleaf-vs-mintlify' },
          { label: 'مقابل GitBook', href: '/ar/compare/nibleaf-vs-gitbook' },
          { label: 'مقابل Docusaurus', href: '/ar/compare/nibleaf-vs-docusaurus' },
          { label: 'بدائل Mintlify', href: '/ar/alternatives/mintlify' },
          { label: 'بدائل GitBook', href: '/ar/alternatives/gitbook' },
          { label: 'بدائل ReadMe', href: '/ar/alternatives/readme' },
          { label: 'بدائل Wiki.js', href: '/ar/alternatives/wikijs' },
        ],
      },
      {
        title: 'موارد',
        links: [
          { label: 'الوثائق', href: 'https://docs.nibleaf.com/ar/getting-started/introduction', external: true },
          { label: 'المدونة', href: '/ar/blog' },
          { label: 'الأدلة العربية', href: '/ar/guides' },
          { label: 'للمطورين', href: '/developers' },
          { label: 'أداة فحص جاهزية RTL', href: '/ar/tools/rtl-documentation-readiness' },
        ],
      },
      {
        title: 'الشركة',
        links: [
          { label: 'من نحن', href: '/ar/about' },
          { label: 'تواصل معنا', href: '/ar/contact' },
          { label: 'الشروط', href: '/terms' },
          { label: 'الخصوصية', href: '/privacy' },
        ],
      },
    ],
    legalLine: (year) => `© ${year} Nibleaf. نبنيه علنًا بترخيص AGPL-3.0.`,
    licenseLabel: 'AGPL-3.0-only',
    sourceLabel: 'الشيفرة المصدرية',
  },
};
