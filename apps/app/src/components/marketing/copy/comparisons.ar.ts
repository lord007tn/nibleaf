import type { AlternativeFacts } from '@/lib/comparison-data';
import {
  checkedOn,
  count,
  GITBOOK_FACTS,
  MINTLIFY_FACTS,
  NIBLEAF_FACTS,
  OUTLINE_LICENSE,
  README_FACTS,
  SCALAR_FACTS,
  usd,
  WIKIJS_FACTS,
} from '@/lib/comparison-facts';
import { draftSource } from './ai.ar';
import { ENTITY_SENTENCE_AR } from './entity-sentence.ar';
import type { RichText } from './types';

/**
 * The Arabic wording of the comparisons in `lib/comparison-data.ts`, written as
 * Arabic. It holds sentences only: `lib/comparison-data.ar.ts` joins them to the
 * English data, which supplies plan names, sources and yes/no values, and the
 * numbers come from `lib/comparison-facts.ts`. Feature rows, plans and
 * alternatives are keyed by their English name; `comparison-data.test.ts` fails
 * when one is missing or a sentence states a different number or plan.
 */

interface PlanText {
  /** Only for Nibleaf's own options, which are not plan names. */
  plan?: string;
  price: string;
  includes: string;
}

export interface PricingText {
  /** Only where the Arabic site has its own page for the source. */
  sourceUrl?: string;
  /** Only where the English label is not the vendor's address. */
  sourceLabel?: string;
  rows: Record<string, PlanText>;
  note?: string;
}

interface FeatureText {
  feature: string;
  nibleaf?: string;
  competitor?: string;
}

interface PageText {
  metaTitle: string;
  metaDescription: string;
  /** The page heading, and its breadcrumb name. */
  heading: string;
  directAnswer: string[];
  faqs: { q: string; a: string }[];
}

export interface ComparisonText extends PageText {
  features: Record<string, FeatureText>;
  pickCompetitor: { title: string; reasons: string[] };
  pickNibleaf: { title: string; reasons: string[] };
  verdict: string[];
}

/** Rows are keyed by the `item` of the English row. */
export interface MigrationText {
  source: string;
  rows: Record<string, string>;
  redirect?: string;
}

export interface RoundupText extends PageText {
  directAnswer: [string];
  sources?: RichText;
  exclusion?: RichText;
  overrides?: typeof ALTERNATIVES_AR;
  migration: MigrationText;
}

const AS_OF = checkedOn('ar');
const { license, release, importNodeLimit } = NIBLEAF_FACTS;
const { starter: mintlifyStarter, pro: mintlifyPro } = MINTLIFY_FACTS;
const { premium: gitbookPremium, ultimate: gitbookUltimate, perUser: gitbookPerUser } = GITBOOK_FACTS;
const { pro: scalarPro } = SCALAR_FACTS;
const { starter: readmeStarter, pro: readmePro } = README_FACTS;

// Counts written as Arabic words. A new value needs its phrase here.
const EDITORS = { 5: 'خمسة محررين', 10: 'عشرة محررين' } as const;
const ONE_USER = { 1: { subject: 'مستخدم واحد', object: 'مستخدمًا واحدًا' } } as const;
const ONE_PROJECT = { 1: 'مشروع واحد' } as const;
const ONE_VERSION = { 1: 'إصدار منشور واحد' } as const;
const MONTHS = { 2: 'شهرين' } as const;
const gitbookFreeUsers = ONE_USER[GITBOOK_FACTS.free.users];

const AVAILABLE = `على Nibleaf Cloud وفي إصدارات الاستضافة الذاتية منذ ${release}`;

const ASK_AI = `يتوفر «اسأل المساعد» مع المصادر وأسئلة المتابعة، واتصال الموقع عبر OpenAI أو OpenRouter وMCP والرؤى ${AVAILABLE}. ${draftSource} فعّل «اسأل المساعد» للقرّاء على حدة بأحد المصدرين. عند الاستضافة الذاتية، يلزم Qdrant للإجابات واختيار الاتصال، والتشفير لحفظ المفاتيح، وClickHouse للرؤى.`;

const SUPPORT_MCP =
  'يستطيع MCP للدعم كتابة المسودات وتعديلها ونقلها وترجمتها وضبط ظهورها، ولا ينشر إلا بعد معاينة مؤكَّدة. ويوفّر مستويات صلاحيات جاهزة (القراءة فقط، ومساعد كتابة الدعم، وصلاحيات مشرف كاملة)، ويُربط بتسجيل الدخول عبر OAuth أو بمفاتيح شخصية تنتهي مدتها، وهو معطّل افتراضيًا عند الاستضافة الذاتية.';

const SELF_HOSTING_CONFIG = `شيفرة مصدرية بترخيص ${license} وإعدادات تشغيل بـ Docker Compose`;
const MARKDOWN_EXPORT = 'تصدير Markdown وMDX. تحقّق من توافق المكوّنات والملفات في الوجهة';
const GITHUB_PREVIEWS = 'معاينات غير قابلة للتغيير لطلبات السحب في حالة مسودة على GitHub';
const OPENAPI_REFERENCES = 'مراجع OpenAPI 3.x يعرضها Scalar';
const LLMS_TXT = 'ملف llms.txt لمساعدي الذكاء الاصطناعي';
const PAGE_TREES = 'العربية وRTL مع شجرة صفحات لكل لغة';
const FROM_DAY_ONE = 'مدمجة منذ البداية';

export const PRICING_AR: Record<string, PricingText> = {
  'Wiki.js': { rows: { 'Wiki.js': { price: 'مجانًا', includes: 'استضافة ذاتية بترخيص AGPL-3.0. توفّر أنت الخادم وقاعدة بيانات PostgreSQL.' } } },
  Nibleaf: {
    sourceUrl: '/ar/pricing',
    sourceLabel: 'nibleaf.com/ar/pricing',
    rows: {
      Cloud: {
        plan: 'السحابة',
        price: 'مجانًا خلال المرحلة التجريبية',
        includes:
          'لوحة تحكم ومواقع وثائق مستضافة، وقاعدة بيانات وتخزين نديرهما عنك، ونطاقات مخصّصة، وتحليلات أساسية، وبحث مدمج. مجانًا خلال المرحلة التجريبية، بلا بطاقة دفع عند التسجيل. وتسري ضوابط الميزات والحصص التي يضعها المشغّل.',
      },
      'Self-hosted': {
        plan: 'الاستضافة الذاتية',
        price: `مجانًا بترخيص ${license}`,
        includes:
          'شيفرة مصدرية عامة وإعدادات للاستضافة الذاتية تشمل التطبيق وواجهة API وعامل المعالجة (worker) وPostgreSQL والذاكرة المؤقتة وتخزينًا متوافقًا مع S3 يضبطه مشغّل الخادم. راجع ملفات الإصدار ومتطلبات التثبيت قبل التشغيل.',
      },
    },
    note: 'لا توجد اليوم خطة سحابية مدفوعة. وتتولى أنت عند الاستضافة الذاتية DNS وTLS والنسخ الاحتياطية والمراقبة والترقيات.',
  },
  Mintlify: {
    rows: {
      Free: {
        price: 'مجانًا',
        includes: `${EDITORS[MINTLIFY_FACTS.freeEditors]}، ونطاق مخصّص، ومحرّر ويب، ومصادقة خاصة بالفريق، وخادم MCP، وملعب API.`,
      },
      Starter: {
        price: `${usd(mintlifyStarter.annual)} شهريًا عند الدفع سنويًا (${usd(mintlifyStarter.monthly)} عند الدفع شهريًا)`,
        includes: `${EDITORS[mintlifyStarter.editors]}، ووكيل للكتابة، وAutopilot، ومعاينات النشر، ورصيد شهري قدره ${count(mintlifyStarter.credits)}.`,
      },
      Pro: {
        price: `${usd(mintlifyPro.annual)} شهريًا عند الدفع سنويًا (${usd(mintlifyPro.monthly)} عند الدفع شهريًا)`,
        includes: `ميزات Starter، وعدد غير محدود من المحررين، والمساعد Assistant، وكلمات المرور، والتحليلات، وواجهات API للإدارة، ورصيد شهري قدره ${count(mintlifyPro.credits)}.`,
      },
      Enterprise: {
        price: 'حسب الطلب',
        includes:
          'الأتمتة، وSSO، وSCIM، والأذونات حسب الأدوار، والرؤى المتقدمة، واتفاقية مستوى خدمة للأداء، ودعم المستودعات المتعددة، والترحيل، والاستضافة الذاتية.',
      },
    },
    note: `تبلغ تكلفة تجاوز الرصيد في Starter وPro ${usd(MINTLIFY_FACTS.overagePerCredit)} لكل وحدة رصيد. ويُحدَّد رصيد Enterprise حسب الطلب. وتوفّر Mintlify أيضًا لخطة Enterprise تصديرًا ثابتًا بصيغة HTML وCSS وJavaScript عند الطلب، وواجهات مخصّصة (headless) تستخدم خدمات مُدارة.`,
  },
  GitBook: {
    rows: {
      Free: {
        price: `${usd(GITBOOK_FACTS.free.price)} شهريًا لكل موقع`,
        includes: `${gitbookFreeUsers.subject}، ونطاق مخصّص، ومحرّر كتلي، ومزامنة GitHub وGitLab، وملاعب API، ومعاينات النشر، ومشاهدات الصفحات.`,
      },
      Premium: {
        price: `${usd(gitbookPremium.annual)} شهريًا لكل موقع + ${usd(gitbookPerUser.annual)} شهريًا لكل عضو في الفريق (عند الدفع سنويًا)`,
        includes: `مساعد بالذكاء الاصطناعي برصيد قدره ${count(gitbookPremium.credits)}، ورؤى متقدمة، ورؤى البحث، وملاحظات المستخدمين، وإعادة التوجيه.`,
      },
      Ultimate: {
        price: `${usd(gitbookUltimate.annual)} شهريًا لكل موقع + ${usd(gitbookPerUser.annual)} شهريًا لكل عضو في الفريق (عند الدفع سنويًا)`,
        includes: `ميزات Premium، ووصول القرّاء بعد المصادقة، ومحتوى متكيّف، وتخصيص المساعد، ورصيد قدره ${count(gitbookUltimate.credits)}.`,
      },
      Enterprise: {
        price: 'حسب الطلب',
        includes: 'SAML SSO، وترحيل يتولاه فريق GitBook، وتكاملات مخصّصة، ودعم مخصّص.',
      },
    },
    note: `تعلن GitBook ${MONTHS[GITBOOK_FACTS.annualFreeMonths]} مجانًا عند الدفع سنويًا. وعند الدفع شهريًا، تبلغ التكلفة الشهرية لكل موقع ${usd(gitbookPremium.monthly)} لخطة Premium و${usd(gitbookUltimate.monthly)} لخطة Ultimate، ويُضاف ${usd(gitbookPerUser.monthly)} شهريًا لكل عضو في الفريق.`,
  },
  ReadMe: {
    rows: {
      Starter: {
        price: 'مجانًا',
        includes: `${ONE_PROJECT[readmeStarter.projects]}، وأدلة Markdown، ومرجع API، و${ONE_VERSION[readmeStarter.publishedVersions]}، ونطاق مخصّص، ومزامنة ثنائية الاتجاه، وتحليلات استخدام لمدة ${readmeStarter.analyticsDays} أيام، وllms.txt، وخادم MCP.`,
      },
      Pro: {
        price: `${usd(readmePro.annual)} شهريًا (عند الدفع سنويًا)`,
        includes: `${ONE_PROJECT[readmePro.projects]}، وعدد غير محدود من الإصدارات، وفروع ومراجعات، ووثائق خاصة، وسجل تغييرات، ووصفات (recipes)، ومكوّنات MDX مخصّصة.`,
      },
      Enterprise: {
        price: 'تواصل مع المبيعات (دفع سنوي)',
        includes: 'SSO/OAuth، وسجلات التدقيق، وأدوار المستخدمين والتحكم في الوصول، وإزالة علامة ReadMe، ودعم مخصّص.',
      },
    },
    note: 'تشمل خطة Starter ميزة Ask AI. وتضيف Pro تخصيص Ask AI وسجلًا لمدة سنة. وتضيف Enterprise واجهة Ask AI API.',
  },
  Docusaurus: {
    sourceLabel: 'ترخيص MIT لمشروع Docusaurus',
    rows: {
      Docusaurus: {
        price: 'مجانًا',
        includes: 'مفتوح المصدر بترخيص MIT. تدفع فقط مقابل استضافة الملفات الثابتة، سواء على GitHub Pages أو Netlify أو خوادمك.',
      },
    },
  },
};

const mintlify: ComparisonText = {
  metaTitle: 'Nibleaf مقابل Mintlify: المحرّر والأسعار وRTL ووثائق API',
  metaDescription: 'قارن بين Nibleaf وMintlify في الأسعار والمحرّر وقابلية نقل Markdown والعربية وRTL وأدوات API وتوفّر الاستضافة الذاتية حاليًا.',
  heading: 'Nibleaf مقابل Mintlify',
  directAnswer: [
    `Mintlify منصة مُدارة ومصقولة، فيها أدوات API وخيار واجهة مخصّصة (headless). وتشمل خطة Enterprise الاستضافة الذاتية والتصدير الثابت عند الطلب. أما Nibleaf فيقدّم محرّرًا مرئيًا فوق Markdown، وسحابة مجانية خلال المرحلة التجريبية، ودعمًا للعربية وRTL، وإصدارًا عامًا للاستضافة الذاتية الكاملة بترخيص ${license}.`,
    ENTITY_SENTENCE_AR,
  ],
  features: {
    'Public self-hosting': {
      feature: 'استضافة ذاتية متاحة للجميع',
      nibleaf: SELF_HOSTING_CONFIG,
      competitor:
        'توفّر خطة Enterprise الاستضافة الذاتية. وتدعم Mintlify أيضًا التصدير الثابت عند الطلب في Enterprise، والواجهات المخصّصة (headless) مع خدمات مُدارة.',
    },
    'WYSIWYG editor over plain Markdown': {
      feature: 'محرّر مرئي فوق Markdown عادي',
      nibleaf: 'كتل بأسلوب Notion، والمحتوى يبقى Markdown',
      competitor: 'محرّر ويب فوق ملفات MDX',
    },
    'Free plan': {
      feature: 'خطة مجانية',
      nibleaf: 'السحابة مجانية خلال المرحلة التجريبية',
      competitor: EDITORS[MINTLIFY_FACTS.freeEditors],
    },
    'Custom domains': { feature: 'نطاقات مخصّصة', competitor: 'مضمّنة في Free' },
    'Arabic & RTL with per-language page trees': {
      feature: PAGE_TREES,
      nibleaf: FROM_DAY_ONE,
      competitor: 'العربية من اللغات الموثّقة. اختبر التحرير وتخطيط القارئ من اليمين إلى اليسار بمحتوى يمثّل وثائقك',
    },
    'Built-in privacy-friendly analytics': {
      feature: 'تحليلات مدمجة تراعي الخصوصية',
      nibleaf: `تحليلات من الطرف الأول. وتتوفر رؤى أصحاب الوثائق (فجوات البحث، وملاحظات القرّاء، ونشاط زواحف الذكاء الاصطناعي، ومؤشرات أداء الويب، مع ClickHouse الاختياري عند الاستضافة الذاتية) ${AVAILABLE}.`,
      competitor: 'تبدأ تحليلات المنصة والوكلاء من Pro. وتتطلب الرؤى المتقدمة خطة Enterprise.',
    },
    'Markdown export & portability': {
      feature: 'تصدير Markdown وقابلية نقله',
      nibleaf: MARKDOWN_EXPORT,
      competitor: 'المحتوى محفوظ في ملفات MDX',
    },
    'llms.txt for AI assistants': { feature: LLMS_TXT, nibleaf: 'يُنشأ لكل موقع منشور' },
    'OpenAPI playground / API try-it': {
      feature: 'ملعب OpenAPI وتجربة API',
      nibleaf: OPENAPI_REFERENCES,
      competitor: 'مضمّن في Free',
    },
    'Preview deployments': { feature: 'معاينات النشر', nibleaf: GITHUB_PREVIEWS, competitor: 'بدءًا من Starter' },
    'Changelog RSS': {
      feature: 'خلاصة RSS لسجل التغييرات',
      nibleaf: 'خلاصة RSS 2.0 لكل سجل تغييرات منشور',
      competitor: 'خلاصة لسجل التغييرات يمكن الاشتراك فيها',
    },
    'Real-time multi-user editing': {
      feature: 'تحرير لحظي لعدة مستخدمين',
      nibleaf: 'تتوفر التعليقات ومراجعة Git، ولا يتوفر التحرير المشترك المباشر ولا إظهار الموجودين في الصفحة',
      competitor: 'تعاون لحظي في محرّر الويب',
    },
    'Git providers': {
      feature: 'مزوّدو Git',
      nibleaf: 'سير عمل ثنائي الاتجاه مع GitHub. أما الاستيراد من GitLab العام ومن مستودعات Git العامة فأحادي الاتجاه',
      competitor: 'GitHub وGitLab. ويتطلب Bitbucket Cloud والمشاريع متعددة المستودعات خطة Enterprise.',
    },
    'Custom components, CSS, and JavaScript': {
      feature: 'مكوّنات وCSS وJavaScript مخصّصة',
      nibleaf: 'مجموعة مختارة من مكوّنات MDX القابلة للنقل، مع إعدادات للهوية البصرية. ولا تُقبل شيفرة حرّة تعمل داخل الموقع',
      competitor: 'مكوّنات مخصّصة، مع التخصيص بـ CSS وJavaScript',
    },
    'Reader personalization and adaptive content': {
      feature: 'التخصيص للقارئ والمحتوى المتكيّف',
      nibleaf: 'وصول خاص للقرّاء، وجماهير مستهدفة، وأذونات لكل صفحة، وربط المجموعات عبر JWT، بلا محتوى متكيّف',
      competitor: 'وصول خاص للفريق في Free، وكلمات مرور في Pro، وOAuth وJWT والتخصيص في Enterprise',
    },
    'Third-party integrations and platform webhooks': {
      feature: 'تكاملات خارجية وwebhooks للمنصة',
      nibleaf: 'GA4 وPlausible وwebhooks من Git والوصول عبر API',
      competitor: 'تبدأ webhooks وwebsockets من Pro. وتُدرج التكاملات ضمن Enterprise.',
    },
    'AI assistant & agent': {
      feature: 'مساعد ووكيل بالذكاء الاصطناعي',
      nibleaf: `${ASK_AI} ${SUPPORT_MCP}`,
      competitor: 'وكيل للكتابة بدءًا من Starter، ومساعد للقرّاء بدءًا من Pro',
    },
    'SSO / SCIM': { feature: 'SSO وSCIM', competitor: 'خطة Enterprise' },
  },
  pickCompetitor: {
    title: 'متى تختار Mintlify بدلًا منه؟',
    reasons: [
      'تريد وكيلًا للكتابة في Starter أو مساعدًا مُدارًا في Pro. أما «اسأل المساعد» في Nibleaf فيحتاج إلى إعداد مزوّد وتفعيله للموقع.',
      'تحتاج إلى التحرير المشترك اللحظي، أو سير عمل GitLab، أو ميزات Enterprise مثل Bitbucket Cloud والمشاريع متعددة المستودعات والاستضافة الذاتية.',
      'تحتاج إلى مكوّنات مخصّصة بلا قيود وCSS أو JavaScript داخل الموقع، أو محتوى متكيّف، أو مجموعة واسعة من التكاملات المُدارة.',
      'تحتاج اليوم إلى SSO وSCIM وضمانات الامتثال المؤسسي.',
    ],
  },
  pickNibleaf: {
    title: 'متى تختار Nibleaf؟',
    reasons: [
      'تريد محرّرًا في المتصفح فوق Markdown قابل للتصدير، وتفضّل خدمة مُدارة في المرحلة التجريبية أو تشغيل المنظومة الكاملة بـ Compose من مصدر عام.',
      'يفضّل كتّابك محرّرًا مرئيًا بأسلوب Notion على تحرير ملفات MDX، ويبقى المحتوى Markdown عاديًا.',
      'تريد محرّرًا يراعي RTL وبحثًا مخصّصًا للعربية، إضافةً إلى التنقل المترجم وتخطيط القارئ.',
      'تريد تحليلات مدمجة للقرّاء، وتقبل معالجة Cloudflare في الخدمة المُدارة.',
      'تريد تصدير Markdown عادي، مع خيار تشغيل المنظومة الكاملة من شيفرة عامة وإعدادات للاستضافة الذاتية.',
    ],
  },
  verdict: [
    'Mintlify هي المنتج الأنضج اليوم. تشمل خطة Free نطاقًا مخصّصًا ومحرّر ويب وخادم MCP وملعب API. وتضيف Starter المعاينات ووكيل الكتابة. وتضيف Pro المساعد. وتوثّق Mintlify التعريب، والواجهات المخصّصة (headless)، والتصدير الثابت عند الطلب في Enterprise. اختبر التحرير وتخطيط القارئ من اليمين إلى اليسار في فترة تجربة.',
    'يتفوّق Nibleaf في الاستضافة الذاتية للمنظومة الكاملة، وتحرير Markdown من المتصفح، والكتابة متعددة اللغات وRTL، وسير عمل مركّز ثنائي الاتجاه مع GitHub، ومراجع OpenAPI يعرضها Scalar ويمكنك استضافتها بنفسك. وما زالت Mintlify متقدمة في التعاون اللحظي، وتنوّع المزوّدين، والمكوّنات المخصّصة التي تعمل داخل الموقع، والتكاملات، والتخصيص، وحوكمة الهوية المؤسسية.',
  ],
  faqs: [
    {
      q: 'هل Nibleaf بديل جيد لـ Mintlify؟',
      a: `قد يكون كذلك إذا كان يهمك تحرير Markdown من المتصفح ودعم العربية وRTL. يغطي Nibleaf Cloud التحرير والنشر بإصدارات والبحث والنطاقات المخصّصة والتحليلات خلال المرحلة التجريبية المجانية، ويمكنك استضافة إصدار ${license} بنفسك. وما زالت Mintlify متقدمة في أدوات API.`,
    },
    {
      q: 'هل Mintlify مفتوحة المصدر؟',
      a: `منصة Mintlify مغلقة المصدر، مع أن بعض مكوّناتها مفتوح المصدر. وتذكر صفحة أسعارها الاستضافة الذاتية في Enterprise فقط. أما مستودع Nibleaf العام فمرخّص بـ ${license}، ويمكن تثبيته بـ Docker Compose.`,
    },
    {
      q: 'كم تكلّف Mintlify؟',
      a: `في ${AS_OF}، تقدّم Mintlify خطة Free، وخطة Enterprise يُحدَّد سعرها حسب الطلب. وتبلغ تكلفة Starter وPro شهريًا ${usd(mintlifyStarter.annual)} و${usd(mintlifyPro.annual)} على الترتيب عند الدفع سنويًا، أو ${usd(mintlifyStarter.monthly)} و${usd(mintlifyPro.monthly)} عند الدفع شهريًا.`,
    },
    {
      q: 'هل أستطيع ترحيل وثائقي من Mintlify إلى Nibleaf؟',
      a: `نعم. يستورد Nibleaf مستودعات GitHub العامة التي تحتوي على docs.json أو mint.json، وينقل التنقل والصفحات والهوية البصرية للموقع. يشمل حدّ ${importNodeLimit} عنصر المجموعات والصفحات معًا. يتوقف الاستيراد إذا تجاوز هذا الحدّ. وإذا فشل الاستيراد من Mintlify لأي سبب، تبقى مسودتك كما كانت. وتبقى المكوّنات غير المدعومة في ملفات MDX المستوردة لتراجعها يدويًا، لأن Nibleaf لا يضمن انتقال طريقة العرض الخاصة بـ Mintlify.`,
    },
    {
      q: 'ما الذي ينقص Nibleaf اليوم مقارنةً بـ Mintlify؟',
      a: 'لا يوفّر Nibleaf حاليًا التحرير المشترك المباشر، ولا الكتابة ثنائية الاتجاه مع GitLab أو Bitbucket، ولا المشاريع متعددة المستودعات (يتزامن موقع Nibleaf مع مستودع واحد)، ولا مكوّنات أو JavaScript بلا قيود داخل الموقع، ولا المحتوى المتكيّف، ولا تنوّع تكاملات Mintlify، ولا SAML SSO وSCIM للمؤسسات كما في Enterprise. ويوفّر Nibleaf الجماهير المستهدفة، وتسليم هوية القارئ عبر JWT، ومعاينات طلبات السحب في حالة مسودة على GitHub، والتصدير، وخلاصة RSS لسجل التغييرات.',
    },
  ],
};

const gitbook: ComparisonText = {
  metaTitle: 'Nibleaf مقابل GitBook: مقارنة واضحة للأسعار والميزات',
  metaDescription: 'Nibleaf مقابل GitBook: الأسعار الحالية، والمحرّر، وسير عمل Git، والعربية وRTL، وقابلية نقل Markdown، وتوفّر الاستضافة الذاتية.',
  heading: 'Nibleaf مقابل GitBook',
  directAnswer: [
    `توفّر GitBook موقعًا مجانيًا ل${gitbookFreeUsers.subject}. وتُحسب تكلفة Premium وUltimate لكل موقع ولكل عضو في الفريق. أما Nibleaf فمنصة توثيق بسحابة مجانية خلال المرحلة التجريبية، وتصدير Markdown، ودعم للعربية وRTL. وتنشر GitBook أيضًا عارض مواقعها بترخيص GPLv3، لكن مساحة العمل والمحرّر يبقيان ضمن الخدمة المستضافة.`,
    ENTITY_SENTENCE_AR,
  ],
  features: {
    'Public self-hosting': {
      feature: 'استضافة ذاتية متاحة للجميع',
      nibleaf: SELF_HOSTING_CONFIG,
      competitor: 'عارض المواقع المنشورة بترخيص GPLv3، من دون مساحة العمل الكاملة',
    },
    'WYSIWYG block editor': {
      feature: 'محرّر كتلي مرئي',
      nibleaf: 'بأسلوب Notion، ويحفظ المحتوى Markdown عاديًا',
      competitor: 'محرّر قائم على الكتل',
    },
    'Custom domain on the free plan': {
      feature: 'نطاق مخصّص في الخطة المجانية',
      nibleaf: 'مضمّن في المرحلة التجريبية المجانية',
      competitor: 'مضمّن في Free',
    },
    'No per-seat fees': {
      feature: 'بلا رسوم لكل مقعد',
      nibleaf: 'السحابة مجانية خلال المرحلة التجريبية',
      competitor: `${usd(gitbookPerUser.annual)} شهريًا لكل عضو في الفريق عند الدفع سنويًا، أو ${usd(gitbookPerUser.monthly)} عند الدفع شهريًا، في Premium وUltimate`,
    },
    'Arabic & RTL with per-language page trees': {
      feature: PAGE_TREES,
      nibleaf: FROM_DAY_ONE,
      competitor: 'لا يدعم GitBook المساهمة بنصوص من اليمين إلى اليسار. تتكيّف الفقرات والعناوين تلقائيًا، لكن قد تختلّ محاذاة القوائم والكتل الأخرى.',
    },
    'Built-in analytics': {
      feature: 'تحليلات مدمجة',
      nibleaf: 'مضمّنة وتراعي الخصوصية',
      competitor: 'مشاهدات الصفحات في كل الخطط. وتبدأ رؤى البحث وملاحظات القرّاء من Premium.',
    },
    'Markdown export & portability': {
      feature: 'تصدير Markdown وقابلية نقله',
      nibleaf: MARKDOWN_EXPORT,
      competitor: 'عبر المزامنة مع GitHub وGitLab',
    },
    'llms.txt for AI assistants': {
      feature: LLMS_TXT,
      nibleaf: 'يُنشأ لكل موقع منشور',
      competitor: 'توفّر أيضًا llms-full.txt، ونسخة Markdown لكل صفحة، وMCP',
    },
    'Two-way git sync': {
      feature: 'مزامنة Git ثنائية الاتجاه',
      nibleaf: 'الكتابة عبر GitHub بطلبات سحب في حالة مسودة. وما زال GitLab أحادي الاتجاه',
      competitor: 'GitHub وGitLab، في الخطة المجانية',
    },
    'API playground': { feature: 'ملعب API', nibleaf: OPENAPI_REFERENCES, competitor: 'في الخطة المجانية' },
    'Preview deployments': { feature: 'معاينات النشر', nibleaf: GITHUB_PREVIEWS, competitor: 'في الخطة المجانية' },
    'Reader authentication & adaptive content': {
      feature: 'مصادقة القرّاء والمحتوى المتكيّف',
      nibleaf: 'دعوات، وتسليم الهوية عبر JWT، ووصول محدّد بالصفحات، بلا تخصيص متكيّف',
      competitor: 'خطة Ultimate',
    },
    'AI search & assistant': {
      feature: 'البحث والمساعد بالذكاء الاصطناعي',
      nibleaf: ASK_AI,
      competitor: 'بحث وإجابات بالذكاء الاصطناعي بدءًا من Premium، برصيد استخدام',
    },
    'SAML SSO': { feature: 'SAML SSO', competitor: 'خطة Enterprise' },
  },
  pickCompetitor: {
    title: 'متى تختار GitBook بدلًا منه؟',
    reasons: [
      'تحتاج اليوم إلى مزامنة GitLab ثنائية الاتجاه. سير العمل ثنائي الاتجاه في Nibleaf مخصّص حاليًا لـ GitHub.',
      'تحتاج إلى محتوى يتكيّف مع القارئ، لا إلى دعوات وتسليم الهوية عبر JWT ووصول محدّد بالصفحات.',
      'تريد مساعدًا مستضافًا بالذكاء الاصطناعي يُشغَّل نيابةً عنك، من دون أن تضبط مزوّدي الاسترجاع والإجابة الاختياريين وتقيّمهم.',
      'تحتاج اليوم إلى SAML SSO أو إلى حوكمة GitBook المؤسسية الناضجة.',
    ],
  },
  pickNibleaf: {
    title: 'متى تختار Nibleaf؟',
    reasons: [
      'تحتاج إلى تشغيل المحرّر ومسار النشر وموقع القارئ معًا على بنيتك. لا تتيح GitBook الاستضافة الذاتية إلا لعارض المواقع المنشورة.',
      'تريد كتابة تراعي RTL، وشجرة صفحات لكل لغة، وبحثًا بالعربية. اختبر ما يقابل ذلك في GitBook بمحتوى يمثّل وثائقك.',
      'تريد أن يبقى محتواك Markdown عاديًا يمكنك تصديره ونقله متى شئت.',
    ],
  },
  verdict: [
    'GitBook منتج مستضاف قوي، يقدّم مزامنة Git وملاعب API ومعاينات النشر في الخطة المجانية، ومصادقة القرّاء وميزات الذكاء الاصطناعي في الخطط الأعلى. وعارض مواقعها المنشورة مفتوح المصدر ويمكن استضافته ذاتيًا، لكن GitBook لا تشجّع هذا المسار ولا تضمن دعمه أو صيانته أو تحديثه، ولا يشمل مساحة العمل والمحرّر المستضافين.',
    `يغطي Nibleaf Cloud التحرير المرئي فوق Markdown، والنشر بإصدارات، والبحث، والنطاقات المخصّصة، والتحليلات، والعربية وRTL، ومعاينات طلبات السحب على GitHub، والوصول الخاص للقرّاء، ومراجع OpenAPI من Scalar. ${ASK_AI} ${SUPPORT_MCP} إذا كنت تحتاج اليوم إلى مزامنة GitLab ثنائية الاتجاه، أو محتوى متكيّف، أو مساعد مستضاف يُشغَّل بالكامل نيابةً عنك، أو SAML، فإن GitBook هي الخيار الأسلم.`,
  ],
  faqs: [
    {
      q: 'هل Nibleaf بديل جيد لـ GitBook؟',
      a: 'قد يكون كذلك للفرق التي تريد محرّرًا كتليًا فوق Markdown، ودعم العربية وRTL، والاستضافة الذاتية للمنظومة الكاملة، ومعاينات طلبات السحب على GitHub، والوصول الخاص للقرّاء. وتقدّم GitBook مزامنة GitLab ثنائية الاتجاه، ومحتوى متكيّفًا، وإجابات مُدارة بالذكاء الاصطناعي، وSSO للمؤسسات. ويحتاج «اسأل المساعد» في Nibleaf إلى مفتاح مزوّد وتفعيله للموقع.',
    },
    {
      q: 'كم تكلّف GitBook؟',
      a: `في ${AS_OF}، تشمل خطة Free في GitBook ${gitbookFreeUsers.object} ونطاقًا مخصّصًا. وعند الدفع سنويًا، تبلغ التكلفة الشهرية لكل موقع ${usd(gitbookPremium.annual)} لخطة Premium و${usd(gitbookUltimate.annual)} لخطة Ultimate، ويُضاف ${usd(gitbookPerUser.annual)} شهريًا لكل عضو في الفريق. ويُحدَّد سعر Enterprise حسب الطلب.`,
    },
    {
      q: 'هل أستطيع استضافة GitBook ذاتيًا؟',
      a: `يمكن استضافة عارض المواقع المنشورة من GitBook ذاتيًا بترخيص GPLv3، لكن GitBook لا تشجّع هذا المسار ولا تضمن دعمه أو صيانته أو تحديثه. ولا يشمل ذلك مساحة العمل والمحرّر المستضافين. أما Nibleaf فينشر منظومته الكاملة بترخيص ${license} مع إعدادات Docker Compose للاستضافة الذاتية.`,
    },
    {
      q: 'هل في Nibleaf مزامنة Git مثل GitBook؟',
      a: 'نعم مع GitHub. يستطيع Nibleaf حفظ تعديلات المتصفح في التزامات على فرع مخصّص، وإنشاء طلب سحب في حالة مسودة أو تحديثه، وتسوية التغييرات الواردة من المستودع، ونشر معاينة غير قابلة للتغيير بوسم noindex. أما اتصالات GitLab الحالية فما زالت أحادية الاتجاه.',
    },
    {
      q: 'أيهما أفضل لوثائق بالعربية أو بلغة RTL؟',
      a: 'يوفّر Nibleaf شجرة صفحات لكل لغة، وواجهة محرّر وقارئ تراعي RTL، وبحثًا بلغتين. يكتشف GitBook النص من اليمين إلى اليسار في الفقرات والعناوين. ولا يدعم المساهمة بهذا الاتجاه، وقد تختلّ محاذاة القوائم والكتل الأخرى.',
    },
  ],
};

const docusaurus: ComparisonText = {
  metaTitle: 'Nibleaf مقابل Docusaurus: منصة توثيق أم موقع ثابت؟',
  metaDescription:
    'Nibleaf مقابل Docusaurus: منصة توثيق من المتصفح مقابل docs-as-code بموقع ثابت، مع مقارنة التحرير والبحث والاستضافة والعربية وRTL والملكية.',
  heading: 'Nibleaf مقابل Docusaurus',
  directAnswer: [
    `Docusaurus مولّد مواقع ثابتة مجاني بترخيص MIT، ومصدره من ملفات MDX محفوظ في Git. أما Nibleaf فمنصة توثيق بمحرّر مرئي ونشر وبحث وتحليلات، وسحابة مجانية خلال المرحلة التجريبية، وإصدار عام للاستضافة الذاتية بترخيص ${license}.`,
    ENTITY_SENTENCE_AR,
  ],
  features: {
    'Open source': { feature: 'مفتوح المصدر', nibleaf: license, competitor: 'MIT' },
    'WYSIWYG editor for non-developers': {
      feature: 'محرّر مرئي لغير المطورين',
      nibleaf: 'كتل بأسلوب Notion فوق Markdown عادي',
      competitor: 'تُحرَّر ملفات MDX في محرّر الشيفرة لديك',
    },
    'Hosted option': {
      feature: 'خيار مستضاف',
      nibleaf: 'سحابة مجانية خلال المرحلة التجريبية على nibleaf.com',
      competitor: 'تبني الملفات الثابتة وتنشرها بنفسك',
    },
    'Publish without a build pipeline': {
      feature: 'النشر من دون مسار بناء',
      nibleaf: 'انشر مباشرةً من المحرّر',
      competitor: 'تبني الملفات الثابتة، ثم تنشرها أو تعيد نشرها',
    },
    'Built-in search': {
      feature: 'بحث مدمج',
      nibleaf: `بحث مدمج من Orama، نصي كامل وتقريبي. وتتوفر روابط الأقسام، وعمليات البحث الأخيرة، والنتائج من اللغات الأخرى، وحالات إعادة المحاولة، والاسترجاع الاختياري عبر Qdrant ${AVAILABLE}`,
      competitor: 'عادةً عبر تكامل Algolia أو إضافات المجتمع',
    },
    'i18n incl. RTL': {
      feature: 'التدويل، ومنه RTL',
      nibleaf: 'شجرة صفحات لكل لغة، والعربية فيها لغة أساسية',
      competitor: 'التدويل مدمج، ولغات RTL مدعومة',
    },
    Versioning: { feature: 'الإصدارات', nibleaf: 'كل نشر لقطة محفوظة', competitor: 'إصدارات الوثائق مدمجة' },
    'Custom domains': { feature: 'نطاقات مخصّصة', competitor: 'عبر الاستضافة التي تنشر عليها' },
    'Built-in reader analytics': {
      feature: 'تحليلات مدمجة للقرّاء',
      nibleaf: `تحليلات أحداث من الطرف الأول. وتتوفر معالجة الأحداث وفق موافقة القارئ، وضوابط حفظ نص البحث، ورؤى أصحاب الوثائق (مع ClickHouse الاختياري عند الاستضافة الذاتية) ${AVAILABLE}.`,
      competitor: 'تضيف أداة التحليلات بنفسك',
    },
    'Full code-level theme control (React)': {
      feature: 'تحكم كامل في المظهر من الشيفرة (React)',
      nibleaf: 'المظهر والهوية البصرية ومكوّنات MDX، من دون شيفرة حرّة',
      competitor: 'مشروع React تملك شيفرته',
    },
    'OpenAPI playground / API try-it': {
      feature: 'ملعب OpenAPI وتجربة API',
      nibleaf: OPENAPI_REFERENCES,
      competitor: 'عبر إضافات المجتمع',
    },
    'Docs-as-code with git and PR reviews': {
      feature: 'سير docs-as-code مع Git ومراجعة طلبات السحب',
      nibleaf: 'كتابة ثنائية الاتجاه عبر GitHub بطلبات سحب في حالة مسودة ومعاينات غير قابلة للتغيير',
      competitor: 'مستودعك هو مصدر الحقيقة',
    },
  },
  pickCompetitor: {
    title: 'متى تختار Docusaurus بدلًا منه؟',
    reasons: [
      'كتّابك مطورون، ووثائقك موجودة في مستودع Git مع مراجعة طلبات السحب.',
      'تريد تحكمًا كاملًا من الشيفرة: هو مشروع React/MDX، فيمكنك تخصيص كل شيء فيه.',
      'تريد استضافة ثابتة مجانية في أي مكان (GitHub Pages أو Netlify أو شبكة CDN لديك) من دون منصة وسيطة.',
      'تعتمد على إضافاته: بحث Algolia، وإضافات OpenAPI، والمدونات، وغيرها.',
    ],
  },
  pickNibleaf: {
    title: 'متى تختار Nibleaf؟',
    reasons: [
      'يكتب وثائقك أشخاص غير مطورين: يمنحهم Nibleaf محرّرًا مرئيًا بأسلوب Notion، من دون حاجة إلى Git أو Node.js.',
      'تريد النشر من المتصفح مع فحص مسبق وتأكيد ولقطات غير قابلة للتغيير ومتابعة لحالة النشر.',
      'تريد بحثًا وتحليلات مدمجة للقرّاء، من دون ربط Algolia أو خدمة تحليلات.',
      'تريد خيارًا مُدارًا مجانيًا خلال المرحلة التجريبية بنطاقات مخصّصة، ولا تحتاج إلى الاستضافة الذاتية فورًا.',
      'تحتاج إلى التحرير بالعربية وRTL في واجهة الكتابة نفسها، لا في الصفحة المنشورة فقط.',
    ],
  },
  verdict: [
    'Docusaurus ممتاز في ما صُمم له. إذا كان مهندسوك مرتاحين للعمل في Git ويريدون التحكم في مشروع React، فهو مجاني وله إصدار عام ناضج.',
    'يتخلى Nibleaf عن جزء من هذا التحكم في الشيفرة مقابل منصة يستطيع غير المتخصصين تشغيلها: محرّر حقيقي، ونشر من المتصفح بتأكيد وطابور نشر، وبحث وتحليلات مدمجة، وخيار مستضاف. وكثيرًا ما يضيق docs-as-code بالفرق عندما يحتاج مديرو المنتج وفريق الدعم والكتّاب التقنيون إلى المساهمة من دون طلب سحب. ولهذه الحالة بُني Nibleaf.',
  ],
  faqs: [
    {
      q: 'هل Docusaurus مجاني؟',
      a: 'نعم. Docusaurus مفتوح المصدر بترخيص MIT. تدفع فقط مقابل استضافة الملفات الثابتة، وقد تكون مجانية على خدمات مثل GitHub Pages.',
    },
    {
      q: 'ما الفرق بين Nibleaf وDocusaurus؟',
      a: `Docusaurus مولّد مواقع ثابتة: المحتوى ملفات MDX في Git، والمطورون يبنون الموقع وينشرونه. أما Nibleaf فمنصة توثيق بمحرّر مرئي فوق Markdown، ونشر بإصدارات، وبحث وتحليلات مدمجة، وسحابة مجانية خلال المرحلة التجريبية، وإصدار عام للاستضافة الذاتية بترخيص ${license}.`,
    },
    {
      q: 'هل يدعم Docusaurus العربية وRTL؟',
      a: 'نعم. يذكر توثيق التدويل في Docusaurus أن اللغات المكتوبة من اليمين إلى اليسار، مثل العربية والعبرية، مدعومة. ويضيف Nibleaf تجربة كتابة تراعي RTL: شجرة صفحات لكل لغة، ومحرّر يتعامل مع نص RTL مباشرةً.',
    },
    {
      q: 'هل أستطيع استضافة Nibleaf وDocusaurus ذاتيًا؟',
      a: 'موقع Docusaurus ملفات ثابتة تقدّمها من أي خادم ويب أو شبكة CDN. أما Nibleaf فتطبيق متكامل بشيفرة مصدرية عامة وإعدادات تشغيل بـ Docker Compose.',
    },
    {
      q: 'أيهما أفضل لغير المطورين؟',
      a: 'Nibleaf. يكتب المساهمون في محرّر مرئي بأسلوب Notion وينشرون من المتصفح. أما في Docusaurus فيحرّرون ملفات MDX، وتمر التغييرات عبر Git ومسار بناء.',
    },
  ],
};

export const COMPARISONS_AR: Record<string, ComparisonText> = {
  'nibleaf-vs-mintlify': mintlify,
  'nibleaf-vs-gitbook': gitbook,
  'nibleaf-vs-docusaurus': docusaurus,
};

const nibleafEntry = {
  facts: {
    editor: 'محرّر مرئي لملفات Markdown',
    git: 'مزامنة ثنائية الاتجاه مع GitHub',
    hosting: 'مستضاف أو مستضاف ذاتيًا',
    license,
    domains: 'متاحة',
    price: 'مجانًا خلال المرحلة التجريبية',
  },
  description:
    'يدعم Nibleaf التحرير والبحث بالعربية وتصدير Markdown ومعاينات طلبات السحب والوصول الخاص للقرّاء. ولا يدعم SAML أو SCIM أو المحتوى المتكيّف.',
  bestFor: 'الفِرق التي تكتب بالعربية والإنجليزية وتريد اختيار مكان استضافة توثيقها.',
};

/** The tools the /alternatives pages list, by name. */
export const ALTERNATIVES_AR: Record<string, { facts: AlternativeFacts; description: string; bestFor: string }> = {
  BookStack: {
    facts: {
      editor: 'محرّر مرئي أو محرّر Markdown',
      git: 'لا يذكر مزامنة Git',
      hosting: 'استضافة ذاتية',
      license: 'MIT',
      domains: 'حدّد عنوان الموقع',
      price: 'مجانًا',
    },
    description: 'ينظّم BookStack الصفحات في كتب وفصول. يمكنك البحث في جميع الكتب أو داخل كتاب بعينه.',
    bestFor: 'الفِرق التي تقسّم أدلّتها الداخلية إلى فصول.',
  },
  MediaWiki: {
    facts: {
      editor: 'Wikitext أو إضافة VisualEditor المرفقة',
      git: 'لا يتضمّن إضافة لمزامنة Git',
      hosting: 'استضافة ذاتية',
      license: 'GPL-2.0-or-later',
      domains: 'حدّد عنوان الخادم',
      price: 'مجانًا',
    },
    description: 'يحفظ MediaWiki التعديلات في قاعدة بيانات ويحتفظ بالإصدارات السابقة ليتمكّن المساهمون من التراجع عن التغييرات.',
    bestFor: 'الفِرق التي تكتب مرجعًا مشتركًا بصيغة Wikitext.',
  },
  Nibleaf: nibleafEntry,
  Docusaurus: {
    facts: {
      editor: 'محرّر شيفرة لملفات MDX',
      git: 'مستودع Git وطلبات سحب',
      hosting: 'استضافة ذاتية',
      license: 'MIT',
      domains: 'عبر مزوّد الاستضافة',
      price: 'مجانًا',
    },
    description: 'يمكنك تضمين مكوّنات React في ملفات MDX. يدعم Docusaurus الإصدارات والتدويل، بما في ذلك اللغات التي تُكتب من اليمين إلى اليسار.',
    bestFor: 'فرق المطورين التي تريد docs-as-code مع تحكم كامل في مشروع React.',
  },
  Starlight: {
    facts: {
      editor: 'أي محرّر شيفرة',
      git: 'ملفات في مستودع Git الخاص بك',
      hosting: 'استضافة ذاتية',
      license: 'MIT',
      domains: 'عبر مزوّد الاستضافة',
      price: 'مجانًا',
    },
    description: 'ينشئ قالب Astro هذا موقعًا ثابتًا من ملفات Markdown أو Markdoc أو MDX، مع البحث والتدويل والوضع الداكن.',
    bestFor: 'مواقع التوثيق الثابتة السريعة بأقل إعداد، خصوصًا إذا كنت تفضّل Astro.',
  },
  Scalar: {
    facts: {
      editor: 'محرّر ويب أو ملفات Markdown وMDX',
      git: 'مزامنة Git ثنائية الاتجاه',
      hosting: 'مستضاف، ويمكنك استضافة مرجع API ذاتيًا',
      license: 'ترخيص MIT لمرجع API وعميله',
      domains: 'متاحة بدءًا من خطة Pro',
      price: `${usd(scalarPro.monthly)} شهريًا أو ${usd(scalarPro.annual)} شهريًا عند الدفع سنويًا (Pro)`,
    },
    description:
      'يولّد Scalar مراجع تفاعلية من OpenAPI أو AsyncAPI ويدعم أدلّة Markdown وMDX. يتطلّب نشر موقع توثيق خطة مدفوعة بعد تجربة مدتها سبعة أيام.',
    bestFor: 'الفِرق التي يكون توثيقها في الأساس مرجع API.',
  },
  GitBook: {
    facts: {
      editor: 'محرّر بالكتل',
      git: 'مزامنة مع GitHub وGitLab',
      hosting: 'مساحة عمل مستضافة',
      license: 'ترخيص GPLv3 لعارض المواقع',
      domains: 'متاحة في خطة Free',
      price: 'مجانًا',
    },
    description: 'تشمل خطة Free في GitBook مستخدمًا واحدًا. وتضيف Premium البحث بالذكاء الاصطناعي، وتضيف Ultimate الوصول بعد تسجيل الدخول.',
    bestFor: 'الفِرق التي تريد أداة توثيق مُدارة ومتكاملة ويناسبها تسعير SaaS.',
  },
  Mintlify: {
    facts: {
      editor: 'محرّر ويب لملفات MDX',
      git: 'GitHub وGitLab',
      hosting: 'مستضاف، والاستضافة الذاتية في خطة Enterprise',
      license: 'المنصة ليست مفتوحة المصدر',
      domains: 'متاحة في خطة Free',
      price: 'مجانًا',
    },
    description: 'تشمل خطة Free في Mintlify بيئة لتجربة API. وتضيف Starter وكيلًا للكتابة ومعاينات، وتضيف Pro المساعد Assistant.',
    bestFor: 'وثائق الشركات الناشئة التي تعتمد كثيرًا على API، حيث الأولوية لأدوات الذكاء الاصطناعي وملعب API.',
  },
};

const isNibleafFree = (infrastructure: string) => ({
  q: 'هل Nibleaf مجاني فعلًا؟',
  a: `Nibleaf Cloud مجاني خلال المرحلة التجريبية، بحدود استخدام عادل وبلا بطاقة دفع. ولا توجد اليوم خطة سحابية مدفوعة. وإصدار الاستضافة الذاتية مجاني بترخيص ${license}، ${infrastructure}`,
});

export const ROUNDUPS_AR: Record<string, RoundupText> = {
  wikijs: {
    metaTitle: '5 بدائل لـ Wiki.js لمواقع الويكي وتوثيق المنتجات (2027)',
    metaDescription:
      'قارن خمسة بدائل لـ Wiki.js يمكنك استضافتها ذاتيًا من حيث المحرّر وسير عمل Git والترخيص. متى تبقى مع Wiki.js وكيف تنقل صفحات Markdown إلى Nibleaf؟',
    heading: 'بدائل Wiki.js',
    directAnswer: [
      `نقارن هنا خمسة من بدائل Wiki.js، وهي Nibleaf (منتجنا، وهو مفتوح المصدر بترخيص ${license})، وBookStack، وMediaWiki، وDocusaurus، وStarlight. يمكنك استضافة هذه الأدوات ذاتيًا مجانًا. ويمكنك تشغيل Nibleaf باستخدام Docker Compose.`,
    ],
    sources: [
      'أطلق Wiki.js ',
      { label: 'الإصدار المستقر 3.0 في 1 نوفمبر 2026', href: WIKIJS_FACTS.release },
      '. إذا كنت تستخدم Wiki.js 2.x، ',
      { label: 'فلا يمكنك ترقية التثبيت الحالي مباشرةً', href: WIKIJS_FACTS.upgrade },
      '. حدّث أولًا إلى أحدث إصدار من سلسلة Wiki.js 2.x. ثم صدّر حزمة نقل واستوردها في تثبيت جديد لـ Wiki.js 3.x. يحفظ Wiki.js 3 الصفحات في قاعدة بيانات ويتطلب ',
      { label: 'PostgreSQL 17 أو 18 أو 19', href: WIKIJS_FACTS.database },
      '. ويتيح ',
      { label: 'محرّر Markdown ومحرّرًا مرئيًا ومزامنة ثنائية الاتجاه مع Git', href: WIKIJS_FACTS.features },
      ' عبر ',
      { label: 'وحدة تخزين Git', href: WIKIJS_FACTS.storage },
      '.',
    ],
    exclusion: ['استبعدنا Outline لأن ترخيصه ', { label: 'Business Source License', href: OUTLINE_LICENSE }, ' ليس ترخيصًا مفتوح المصدر.'],
    overrides: {
      Nibleaf: {
        ...nibleafEntry,
        description: 'تكتب في المتصفح ويحفظ Nibleaf كل صفحة بصيغة Markdown. يمكنك النشر على Nibleaf Cloud أو تشغيل Nibleaf على خوادمك.',
      },
    },
    migration: {
      source:
        'لا يوجد في Nibleaf مستورد خاص بـ Wiki.js. يمكن لمزامنة Git في Wiki.js حفظ ملفات Markdown في مستودع GitHub. استخدم نسخة من المستودع حتى لا تغيّر طلبات السحب من Nibleaf موقع الويكي. أبقِ الصفحات الخاصة في مستودع خاص. في موقع جديد على Nibleaf، اختر مستودع Git من الإعدادات ← استيراد، ثم اختر الإعداد من إعدادات Git. يعمل اتصال Git مع المستودعات العامة والخاصة. للمزامنة بعد كل دفع، أضف webhook في GitHub.',
      rows: {
        pages:
          'بصفتك مالك الموقع أو مشرفًا، اربط المستودع برمز دقيق الصلاحيات من GitHub. اضبط مسار المحتوى على المجلد الذي يضمّ صفحاتك، مثل `en`. اختر استيراد المستندات الحالية لإنشاء مسودات من ملفات `.md` و`.mdx` في المجلد الذي اخترته.',
        layout: 'تصبح المجلدات مجموعات في قائمة التنقّل. أعد كتابة التنسيقات الخاصة بـ Wiki.js بصيغة Markdown وراجع الروابط قبل النشر.',
        access:
          'تبقى الصور والمرفقات في المستودع. ارفع الصور إلى Nibleaf واستضف المرفقات في مكان يمكن للقرّاء الوصول إليه وحدّث الروابط. لا ينتقل سجلّ الصفحات والوسوم والصلاحيات والتعليقات من Wiki.js. المواقع الجديدة عامة تلقائيًا، لذا اضبط وصول القرّاء قبل النشر.',
      },
    },
    faqs: [
      {
        q: 'متى نواصل استخدام Wiki.js؟',
        a: 'واصل استخدام Wiki.js إذا كنت تستضيف موقع الويكي بنفسك وتحتاج إلى تسجيل الدخول عبر SAML والمزامنة ثنائية الاتجاه مع Git معًا. لا يدعم Nibleaf تسجيل الدخول عبر SAML. يدعم BookStack تسجيل الدخول عبر SAML لكنه لا يذكر مزامنة Git ضمن مزاياه.',
      },
      { q: 'هل يمكننا نقل موقع ويكي خاص مع إبقاء المستودع خاصًا؟', a: 'نعم. اربط مستودع GitHub خاصًا واجعل موقعك في Nibleaf خاصًا قبل النشر.' },
    ],
  },
  mintlify: {
    metaTitle: 'بدائل Mintlify: 5 أدوات مستضافة ومفتوحة المصدر (2027)',
    metaDescription:
      'قارن خمسة بدائل لـ Mintlify من حيث المحرّر وسير عمل Git والاستضافة والترخيص والنطاقات المخصّصة وأقل سعر، وتعرّف على خطوات نقل وثائقك إلى Nibleaf.',
    heading: 'بدائل Mintlify',
    migration: {
      source: `يقرأ Nibleaf ملف \`docs.json\` أو \`mint.json\` من مستودع GitHub عام، حتى ${importNodeLimit} مجموعة وصفحة في كل استيراد. ويتوقف الاستيراد إذا أُدرجت في التنقّل صفحة لا ملف لها في المستودع. يتخطّى Nibleaf الملفات التي يستبعدها ملف \`.mintignore\` الموجود بجانب ملف الإعدادات. إذا وردت صفحة مستبعدة في قائمة التنقّل، يتوقف الاستيراد. يحفظ Nibleaf اللغات والإصدارات والصفحات معًا. لا تنتقل صفحات الإصدار \`main\` إلى الإصدار الذي يحمل الاسم نفسه إلا عند نجاح الاستيراد. لا توجد معاينة، فاستورد إلى موقع جديد أولًا.`,
      rows: {
        pages: 'الصفحات ومجموعات التنقّل',
        languages: 'اللغات والإصدارات',
        images: 'الصور الموجودة في المستودع',
        branding: 'اللون الأساسي والشعار وأيقونة الموقع وروابط التنقّل، إذا لم تكن مضبوطة في موقعك على Nibleaf',
        addresses: 'تُبنى روابط الصفحات من أسماء مجموعات التنقّل واسم الملف',
        components: 'تصبح التبويبات والخطوات والأقسام القابلة للطي نصًا عاديًا، تحت عنوان إذا كان لها عنوان',
        restricted: 'تُخفى عن جميع القرّاء الصفحات التي يحدّدها المستودع على أنها مقيّدة',
        dashboardAccess: 'القيود المضبوطة في لوحة تحكم Mintlify فقط. تحقّق ممّن يستطيع قراءة هذه الصفحات قبل النشر',
        redirects:
          'تُستبعد عمليات إعادة التوجيه وتعرض نتيجة الاستيراد عددها. بعد الاستيراد، أضف كل عملية في الإعدادات ← إعادة التوجيه، مثلًا من `/old-guide` إلى `/guides/setup`.',
        api: 'صفحات API المولَّدة من ملف OpenAPI',
        snippets: 'لا يُدرج نص المقاطع القابلة لإعادة الاستخدام، ولا تُعرض مكوّنات React المخصّصة. ويبقى النص الموجود داخل المكوّن ظاهرًا',
      },
    },
    directAnswer: [
      `نقارن هنا خمسة من بدائل Mintlify، وهي Nibleaf (منتجنا، وهو مفتوح المصدر بترخيص ${license})، وDocusaurus، وStarlight، وScalar، وGitBook. يمكنك استضافة Nibleaf بنفسك باستخدام Docker Compose.`,
    ],
    faqs: [
      {
        q: 'ما أفضل بديل مفتوح المصدر لـ Mintlify؟',
        a: `Docusaurus وStarlight خياران قويان مفتوحا المصدر إذا كنت تفضّل مولّدًا ثابتًا وسير docs-as-code. أما Nibleaf فهو خيار المنظومة الكاملة: يشمل مستودعه العام المرخّص بـ ${license} إعدادات تشغيل بـ Docker Compose.`,
      },
      {
        q: 'ما أفضل بديل مجاني لـ Mintlify؟',
        a: 'Docusaurus وStarlight برنامجان مجانيان، وتتوقف تكلفة الاستضافة على المكان الذي تنشر فيه الملفات الثابتة. وNibleaf Cloud مجاني خلال المرحلة التجريبية. وتقدّم Mintlify أيضًا خطة Free.',
      },
      {
        q: 'لماذا قد أنتقل من Mintlify؟',
        a: 'من الأسباب الشائعة أن تريد نموذج ملكية مختلفًا، أو سير docs-as-code بموقع ثابت، أو Markdown قابلًا للتصدير في محرّر من المتصفح، أو سير كتابة يراعي RTL مع بحث بالعربية. اختبر هذه الاحتياجات في المنتجين، فما زالت Mintlify خيارًا قويًا.',
      },
      isNibleafFree('ويدفع المشغّلون فقط مقابل بنيتهم التحتية وخدماتهم.'),
    ],
  },
  gitbook: {
    metaTitle: 'بدائل GitBook: 5 أدوات مفتوحة المصدر ومستضافة (2027)',
    metaDescription:
      'قارن خمسة بدائل لـ GitBook من حيث المحرّر وسير عمل Git والاستضافة والترخيص والنطاقات المخصّصة وأقل سعر، وتعرّف على خطوات نقل وثائقك إلى Nibleaf.',
    heading: 'بدائل GitBook',
    migration: {
      source: `يقرأ Nibleaf مساحة GitBook من مستودع Git Sync العام الخاص بها على GitHub، حتى ${importNodeLimit} من الصفحات والمجموعات في الاستيراد الواحد. وقبل أن تستورد، تعرض المعاينة الروابط المعطّلة وعمليات إعادة التوجيه والمحتوى الذي سيتغيّر. وتنبّهك إلى ما يُستبعد من صور الغلاف والوسوم وكلمات البحث وقيم المتغيّرات ومقاسات الصور والصور المخصّصة للوضع الداكن. ولا تنبّهك إلى تغيّر الملفات المرفقة أو حذف أسماء مجموعات الصفحات من العناوين.`,
      rows: {
        pages: 'الصفحات والصفحات الفرعية وترتيبها',
        blocks: 'التنبيهات والتبويبات والخطوات وكتل الشيفرة والمعادلات',
        images: 'الصور وشروحها',
        links: 'الروابط بين الصفحات',
        redirects: 'حتى 100 عملية إعادة توجيه في `.gitbook.yaml`، إذا لم يكن في موقعك على Nibleaf أي منها بعد',
        addresses: 'لا يبقى اسم مجموعة الصفحات في روابط صفحاتها',
        conditions: 'يُستبعد النص المشروط. وتُستورد الصفحة مخفية إذا كان في إعداداتها شرط `if` أو تعذّرت قراءة شرط فيها',
        reusable: 'يُنسخ المحتوى القابل لإعادة الاستخدام إلى كل صفحة تستخدمه. وتُستبعد الملفات التي يقيّدها شرط أو تتعذّر قراءة إعداداتها',
        variables: 'تعرض المتغيّرات أسماءها بدلًا من قيمها',
        api: 'تصبح عمليات API بطاقات',
        schemas: 'مخططات API',
        covers: 'تُستبعد صور الغلاف والوسوم وكلمات البحث. وتذكر المعاينة الصفحات المتأثّرة',
        imageSizes: 'مقاسات الصور والصور المخصّصة للوضع الداكن',
        site: 'التعليقات وطلبات التغيير وتصميم الموقع ونطاقك',
      },
      redirect: 'ليبقى رابط قديم يعمل، أضفه إلى `.gitbook.yaml` قبل الاستيراد:',
    },
    directAnswer: [
      `نقارن هنا خمسة من بدائل GitBook، وهي Nibleaf (منتجنا، وهو مفتوح المصدر بترخيص ${license})، وDocusaurus، وStarlight، وScalar، وMintlify. يمكنك استضافة Nibleaf بنفسك باستخدام Docker Compose.`,
    ],
    faqs: [
      {
        q: 'ما أفضل بديل مفتوح المصدر لـ GitBook؟',
        a: `Docusaurus وStarlight خياران قويان مفتوحا المصدر إذا كنت تفضّل مولّدًا ثابتًا. وNibleaf أقرب إلى سير عمل GitBook بمحرّر المتصفح، ويوفّر سحابة مجانية خلال المرحلة التجريبية وإصدارًا عامًا للاستضافة الذاتية بترخيص ${license}.`,
      },
      {
        q: 'ما أرخص بديل لـ GitBook بنطاق مخصّص؟',
        a: 'تشمل خطة Free في GitBook وخطة Free في Mintlify نطاقًا مخصّصًا. ويشمل Nibleaf النطاقات المخصّصة في سحابته المجانية خلال المرحلة التجريبية. وتدعم المولّدات الثابتة النطاقات المخصّصة عبر الاستضافة التي تختارها.',
      },
      {
        q: 'هل أستطيع استضافة بديل لـ GitBook ذاتيًا؟',
        a: `نعم. ينتج Docusaurus وStarlight ملفات ثابتة تستضيفها في أي مكان. ويستطيع عارض GitBook المرخّص بـ GPLv3 نشر موقع قارئ تستضيفه بنفسك، من دون مساحة العمل المستضافة الكاملة. وينشر Nibleaf منظومته الكاملة بترخيص ${license} مع إعدادات تشغيل بـ Docker Compose.`,
      },
      {
        q: 'ما الذي ينقص Nibleaf مقارنةً بـ GitBook؟',
        a: `ينقص Nibleaf الكتابة ثنائية الاتجاه مع GitLab، والمحتوى المتكيّف، وSAML SSO. ${ASK_AI} ${SUPPORT_MCP}`,
      },
    ],
  },
  readme: {
    metaTitle: 'بدائل ReadMe: 5 خيارات لوثائق API والمنتجات (2027)',
    metaDescription:
      'قارن خمسة بدائل لـ ReadMe من حيث المحرّر وسير عمل Git والاستضافة والترخيص والنطاقات المخصّصة وأقل سعر، وتعرّف على خطوات نقل وثائقك إلى Nibleaf.',
    heading: 'بدائل ReadMe',
    migration: {
      source:
        'لا يوجد في Nibleaf مستورد خاص بـ ReadMe. صدّر أدلّتك كملفات Markdown وجهّزها يدويًا ثم استخدم مستورد GitBook. يتطلّب هذا المستورد مستودع GitHub عامًا. احذف المحتوى الخاص قبل رفع أي ملفات. إذا كانت وثائقك في مستودع خاص، فاستخدم اتصال Git بدلًا من ذلك.',
      rows: {
        pages: 'الصفحات والصفحات الفرعية وترتيبها إذا أدرجتها في `SUMMARY.md`',
        categories: 'تصبح عناوين الفئات في `SUMMARY.md` عناوين في الشريط الجانبي',
        blocks: 'للاحتفاظ بالمحتوى القابل لإعادة الاستخدام والتضمينات وجداول ReadMe، أعِد كتابتها بصيغة Markdown. تتعطّل روابط مثل `doc:limits`.',
        api: 'أعِد بناء مرجع API من ملف OpenAPI وأنشئ الإصدارات والترجمات من جديد يدويًا',
      },
    },
    directAnswer: [
      `نقارن هنا خمسة من بدائل ReadMe، وهي Nibleaf (منتجنا، وهو مفتوح المصدر بترخيص ${license})، وScalar، وMintlify، وDocusaurus، وStarlight. يمكنك استضافة Nibleaf بنفسك باستخدام Docker Compose.`,
    ],
    faqs: [
      {
        q: 'ما أفضل بديل مفتوح المصدر لـ ReadMe؟',
        a: `لمراجع API، لدى Scalar عميل مفتوح المصدر، وهي تولّد المراجع من مستندات OpenAPI. ويغطي Docusaurus ذلك عبر إضافات المجتمع. ويشمل إصدار Nibleaf العام بترخيص ${license} مراجع OpenAPI يعرضها Scalar إلى جانب محرّر الأدلة.`,
      },
      {
        q: 'كم تكلّف ReadMe؟',
        a: `في ${AS_OF}، خطة Starter في ReadMe مجانية ل${ONE_PROJECT[readmeStarter.projects]} مع مرجع API ونطاق مخصّص وAsk AI. وتبلغ تكلفة Pro ${usd(readmePro.annual)} شهريًا عند الدفع سنويًا ل${ONE_PROJECT[readmePro.projects]}. ويُحدَّد سعر Enterprise السنوي حسب الطلب.`,
      },
      {
        q: 'هل في Nibleaf مرجع API تفاعلي مثل ReadMe؟',
        a: 'نعم. يتحقق Nibleaf من مستندات OpenAPI 3.x، وينشر صفحات مولَّدة لنقاط API والمخططات بـ Scalar، ويتيح تجربة API من المتصفح إلى جانب الأدلة والتوثيق بالعربية والإنجليزية.',
      },
      isNibleafFree('ويدفع المشغّلون مقابل بنيتهم التحتية وخدماتهم.'),
    ],
  },
};
