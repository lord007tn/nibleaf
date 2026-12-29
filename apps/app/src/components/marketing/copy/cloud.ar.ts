import { landingAr } from './landing.ar';
import type { CloudCopy } from './types';

// Written as Arabic, not translated line by line. Facts match cloud.en.ts.
// Terms follow pricing.ar.ts and landing.ar.ts, whose feature list this page
// shows: «المرحلة التجريبية» (beta), «بطاقة دفع», «الاستضافة الذاتية».
export const cloudAr: CloudCopy = {
  meta: {
    title: 'Nibleaf Cloud: مواقع توثيق مستضافة',
    description:
      'استضافة مُدارة لـ Nibleaf، نتولى فيها إدارة لوحة التحكم وقاعدة البيانات والتخزين وإجراء التحديثات نيابةً عنك. مجانية خلال المرحلة التجريبية، بلا بطاقة دفع عند التسجيل.',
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
  selfHost: {
    title: landingAr.paths.title,
    body: 'تفضّل خوادمك الخاصة؟ ثبّت الإصدار المرخّص بموجب AGPL-3.0 باستخدام Docker Compose. وتتاح المزايا الجديدة في الاستضافة الذاتية عند طرح إصدار يشملها.',
    cta: landingAr.paths.selfHost.cta,
  },
};
