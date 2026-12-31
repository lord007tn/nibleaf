import { landingAr } from './landing.ar';
import type { CloudCopy } from './types';

// Written as Arabic, not translated line by line. Facts match cloud.en.ts.
// Terms follow pricing.ar.ts and landing.ar.ts, whose feature list this page
// shows: «المرحلة التجريبية» (beta), «بطاقة دفع», «الاستضافة الذاتية».
export const cloudAr: CloudCopy = {
  meta: {
    title: 'Nibleaf Cloud: توثيق وقاعدة معرفة مستضافة',
    description: 'انشر قاعدة معرفة عامة أو مركز مساعدة أو ويكي لفريقك دون أن تشغّل خادمًا. مجاني خلال المرحلة التجريبية، بلا بطاقة دفع عند التسجيل.',
    breadcrumb: ['الرئيسية', 'السحابة'],
  },
  header: {
    eyebrow: 'Nibleaf Cloud',
    title: 'مواقع توثيق مستضافة، مجانًا خلال المرحلة التجريبية',
    body: 'نشغّل Nibleaf عنك: نستضيف لوحة التحكم وقاعدة البيانات والتخزين، ونتولى التحديثات. وتكتب أنت بأكثر من لغة، والكتابة من اليمين إلى اليسار جزء أساسي من المنتج.',
    primaryCta: { label: 'أنشئ حسابًا مجانيًا', href: '/sign-up' },
    secondaryCta: { label: 'اطّلع على الأسعار', href: '/ar/pricing' },
  },
  included: { eyebrow: 'المزايا المضمّنة', title: 'ما تحصل عليه في Nibleaf Cloud', items: landingAr.more.items },
  buyer: {
    title: 'قبل أن تبدأ على السحابة',
    items: [
      {
        title: 'ما يمكنك نشره',
        body: 'انشر قاعدة معرفة عامة أو مركز مساعدة أو دليلًا لمنتجك. وإذا أردت ويكي داخليًا، فاجعل قراءة الموقع متاحة لفريقك وحده.',
        link: { label: 'اختر من يستطيع قراءة موقعك', href: 'https://docs.nibleaf.com/ar/secure-access/private-reader-access' },
      },
      {
        title: 'أول نشر',
        body: 'سجّل ببريدك الإلكتروني أو بحساب Google، وسمِّ موقعك، واكتب صفحتين. اختر «نشر»، وراجع التغييرات، ثم اختر «انشر الآن». يستغرق الدليل نحو 10 دقائق.',
        link: { label: 'اتبع دليل الموقع الأول', href: 'https://docs.nibleaf.com/ar/getting-started/cloud' },
      },
      {
        title: 'القيود',
        body: 'لا يتوفر التحرير المشترك المباشر في الصفحة نفسها، ولا SAML أو SCIM. ولإجابات المساعد والاستيراد والتصدير حدود استخدام. ولا تتضمن المرحلة التجريبية ضمانًا لاستمرار الخدمة أو للدعم.',
        link: { label: 'اقرأ القيود المعروفة', href: 'https://docs.nibleaf.com/ar/reference/known-limitations' },
      },
      {
        title: 'إذا قررت المغادرة',
        body: 'نزّل كل صفحات إصدارك المنشور بصيغة Markdown. أما PDF وHTML الثابت فلا يحتويان إلا على الصفحات التي يستطيع القرّاء فتحها عند إنشاء التصدير. لا يشمل التصدير التعليقات ولا التحليلات ولا أعضاء الفريق.',
        link: { label: 'صدّر وثائقك', href: 'https://docs.nibleaf.com/ar/use-nibleaf/exports' },
      },
    ],
  },
  selfHost: {
    title: landingAr.paths.title,
    body: 'تفضّل خوادمك الخاصة؟ ثبّت الإصدار المرخّص بموجب AGPL-3.0 باستخدام Docker Compose. وتتاح المزايا الجديدة في الاستضافة الذاتية عند طرح إصدار يشملها.',
    cta: landingAr.paths.selfHost.cta,
  },
};
