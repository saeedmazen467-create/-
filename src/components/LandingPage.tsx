import { useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  KeyRound,
  Lock,
  Menu,
  Server,
  ShieldCheck,
  Terminal,
  X,
} from 'lucide-react';
import type { DiscordUserProfile, PlanId, PlanSpec } from '../types/hosting';
import { getPlanMonthlySar, getPlanYearlySar } from '../utils/hostingLogic';

const HERO_IMAGE = '/src/assets/images/hero_server_infrastructure_1798581288030.jpg';
const CONSOLE_IMAGE = '/src/assets/images/console_container_visual_1798581287567.jpg';
const SECURITY_IMAGE = '/src/assets/images/security_vault_visual_1798581288034.jpg';

interface LandingPageProps {
  user: DiscordUserProfile | null;
  plans: PlanSpec[];
  authLoading: boolean;
  signingIn: boolean;
  authError: string | null;
  onSignIn: () => void;
  onEnterApp: () => void;
  onSelectPlanIntent: (planId: PlanId) => void;
  onOpenStatus?: () => void;
}

const FAQS = [
  {
    q: 'هل يمكن لأي شخص الدخول إلى لوحة تحكم البوتات؟',
    a: 'لا. النظام مغلق بالكامل ومرتبط بصلاحيات الخادم. لا يُسمح بفتح لوحة التحكم أو إنشاء بوتات إلا بعد تسجيل الدخول عبر ديسكورد ووجود اشتراك نشط مفعّل من الإدارة.',
  },
  {
    q: 'كيف يتم تفعيل اشتراكي بعد اختيار الباقة؟',
    a: 'بعد تسجيل الدخول بحساب ديسكورد الخاص بك، يمكنك إرسال طلب اشتراك لتراجعه الإدارة وتفعّله مباشرة لحسابك، أو إدخال كود تفعيل صادر من الإدارة.',
  },
  {
    q: 'ما اللغات والبيئات المدعومة لاستضافة بوتات ديسكورد؟',
    a: 'يدعم Q1 Host بيئات Node.js 20 LTS و Python 3.12 و Bun 1.1 مع قوالب جاهزة لبوتات الحماية والإدارة والتذاكر والترحيب والموسيقى.',
  },
  {
    q: 'هل يمكنني إدارة الملفات ومتغيرات البيئة بأمان؟',
    a: 'نعم، تتوفر مساحة مستقلة لكل بوت تحتوي على محرر ملفات وأكواد وإدارة مخفية بصرياً لمتغيرات البيئة مثل DISCORD_TOKEN مع عزل تام بين حسابات المشتركين.',
  },
];

export function LandingPage({
  user,
  plans,
  authLoading,
  signingIn,
  authError,
  onSignIn,
  onEnterApp,
  onSelectPlanIntent,
  onOpenStatus,
}: LandingPageProps) {
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'yearly'>('monthly');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [consoleImgFailed, setConsoleImgFailed] = useState(false);
  const [securityImgFailed, setSecurityImgFailed] = useState(false);

  const primaryCta = () => {
    if (user) {
      onEnterApp();
    } else {
      onSignIn();
    }
  };

  return (
    <div className="min-h-screen bg-[#0A0D12] text-slate-100 flex flex-col">
      {/* 3-Zone Top Navigation Bar */}
      <header className="sticky top-0 z-40 bg-[#0A0D12]/90 backdrop-blur-md border-b border-[#1F2735]">
        <div className="max-w-[1200px] mx-auto px-5 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <a
            href="#top"
            dir="ltr"
            className="text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            Q1 Host
          </a>

          {/* Zone 2: 4 concise single-line text nav links */}
          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-400">
            <a href="#features" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              المميزات
            </a>
            <a href="#pricing" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              الباقات
            </a>
            <a href="#workflow" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              كيف يعمل
            </a>
            <a href="#faq" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              الأسئلة
            </a>
          </nav>

          {/* Zone 3: 1 primary action */}
          <div className="hidden md:flex items-center shrink-0">
            <button
              type="button"
              onClick={primaryCta}
              disabled={authLoading || signingIn}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {signingIn ? 'جاري الاتصال...' : user ? 'دخول لوحة التحكم' : 'دخول عبر ديسكورد'}
            </button>
          </div>

          <button
            type="button"
            aria-label={mobileMenuOpen ? 'إغلاق القائمة' : 'فتح القائمة'}
            onClick={() => setMobileMenuOpen((v) => !v)}
            className="md:hidden p-2.5 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg border border-[#1F2735] text-slate-200 hover:bg-[#11161F] cursor-pointer"
          >
            {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>

        {/* Mobile Drawer Menu */}
        {mobileMenuOpen && (
          <div className="md:hidden border-t border-[#1F2735] bg-[#11161F] px-5 py-4 space-y-2">
            <a
              href="#features"
              onClick={() => setMobileMenuOpen(false)}
              className="block py-2.5 text-sm font-medium text-slate-200 hover:text-white"
            >
              المميزات
            </a>
            <a
              href="#pricing"
              onClick={() => setMobileMenuOpen(false)}
              className="block py-2.5 text-sm font-medium text-slate-200 hover:text-white"
            >
              الباقات
            </a>
            <a
              href="#workflow"
              onClick={() => setMobileMenuOpen(false)}
              className="block py-2.5 text-sm font-medium text-slate-200 hover:text-white"
            >
              كيف يعمل
            </a>
            <a
              href="#faq"
              onClick={() => setMobileMenuOpen(false)}
              className="block py-2.5 text-sm font-medium text-slate-200 hover:text-white"
            >
              الأسئلة
            </a>
            <div className="pt-2">
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  primaryCta();
                }}
                disabled={authLoading || signingIn}
                className="w-full py-3 px-4 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors cursor-pointer"
              >
                {signingIn ? 'جاري الاتصال...' : user ? 'دخول لوحة التحكم' : 'دخول عبر ديسكورد'}
              </button>
            </div>
          </div>
        )}
      </header>

      <main id="top" className="flex-1">
        {/* Hero Split */}
        <section className="max-w-[1200px] mx-auto px-5 pt-12 pb-14 lg:pt-16 lg:pb-16">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-center">
              <p className="text-xs font-medium text-blue-400 mb-4 tracking-wide">
                استضافة سحابية مغلقة · Node.js و Python و Bun
              </p>
              <h1
                className="font-bold text-white leading-[1.2] tracking-tight mb-5"
                style={{ fontSize: 'clamp(2.15rem, 3.8vw, 3.4rem)', textWrap: 'balance' }}
              >
                استضف بوتات ديسكورد في بيئة معزولة لا يدخلها إلا المشترك
              </h1>
              <p className="text-base text-slate-400 leading-[1.75] max-w-xl mb-8">
                لوحة تحكم موحدة لإدارة التشغيل، قراءة سجل الكونسول، تعديل الملفات، وحفظ متغيرات البيئة.
                الوصول مقفول برمجياً على مستوى قاعدة البيانات ولا يُفتح إلا باشتراك نشط وموثّق.
              </p>

              {authError && (
                <div
                  role="alert"
                  className="mb-5 p-3.5 rounded-lg bg-red-500/10 border border-red-500/25 text-sm text-red-300"
                >
                  {authError}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={primaryCta}
                  disabled={authLoading || signingIn}
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <span>{user ? 'الانتقال إلى لوحة التحكم' : 'تسجيل الدخول عبر ديسكورد'}</span>
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <a
                  href="#pricing"
                  className="inline-flex items-center px-5 py-3 rounded-lg border border-[#1F2735] bg-[#11161F] hover:bg-[#171E2B] text-slate-200 text-sm font-medium transition-colors whitespace-nowrap shrink-0"
                >
                  استعراض الباقات
                </a>
              </div>
              <p className="mt-4 text-xs text-slate-500">
                تسجيل دخول مباشر بحساب ديسكورد · التفعيل يتم عبر الإدارة أو كود اشتراك
              </p>
            </div>

            <div className="lg:col-span-6 relative min-h-[280px] lg:min-h-[420px] rounded-xl overflow-hidden border border-[#1F2735] bg-[#11161F]">
              {!heroImgFailed ? (
                <img
                  src={HERO_IMAGE}
                  alt="خوادم استضافة سحابية مخصصة لبوتات ديسكورد"
                  referrerPolicy="no-referrer"
                  onError={() => setHeroImgFailed(true)}
                  className="w-full h-full object-cover lg:h-full"
                />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center bg-[#11161F] p-8 text-center">
                  <Server className="w-12 h-12 text-blue-500 mb-3" />
                  <p className="text-sm text-slate-300">بنية استضافة Q1 Host المعزولة</p>
                </div>
              )}
              <div className="absolute inset-0 bg-gradient-to-t from-[#0A0D12]/80 via-[#0A0D12]/15 to-transparent pointer-events-none" />
              <div className="absolute bottom-4 inset-x-4 flex items-center justify-between text-xs text-slate-200 border-t border-white/10 pt-3">
                <span>عزل كامل لكل مشترك</span>
                <span className="font-mono tabular-nums text-slate-300" dir="ltr">
                  TLS 1.3 · RBAC
                </span>
              </div>
            </div>
          </div>

          {/* 4-column specs row below the hero split */}
          <div className="mt-10 grid grid-cols-2 lg:grid-cols-4 border border-[#1F2735] rounded-xl bg-[#11161F] overflow-hidden">
            <div className="p-5 border-b border-l lg:border-b-0 border-[#1F2735]">
              <p className="text-2xl font-semibold text-white font-mono tabular-nums mb-1 text-right">
                <span dir="ltr" className="inline-block">99.9%</span>
              </p>
              <p className="text-xs text-slate-400">استقرار مستهدف للخوادم</p>
            </div>
            <div className="p-5 border-b lg:border-b-0 lg:border-l border-[#1F2735]">
              <p className="text-lg font-semibold text-white font-mono tabular-nums mb-1.5 text-right">
                <span dir="ltr" className="inline-block">3 Runtimes</span>
              </p>
              <p className="text-xs text-slate-400">Node.js 20 · Python 3.12 · Bun</p>
            </div>
            <div className="p-5 border-l border-[#1F2735]">
              <p className="text-lg font-semibold text-white mb-1.5">دخول مغلق بالكامل</p>
              <p className="text-xs text-slate-400">لا تُفتح اللوحة دون اشتراك نشط</p>
            </div>
            <div className="p-5">
              <p className="text-lg font-semibold text-white mb-1.5">تفعيل ذرّي فوري</p>
              <p className="text-xs text-slate-400">عبر كود لمرة واحدة أو موافقة الإدارة</p>
            </div>
          </div>
        </section>

        {/* Capabilities Bento Grid */}
        <section id="features" className="scroll-mt-16 max-w-[1200px] mx-auto px-5 py-16 border-t border-[#1F2735]">
          <div className="max-w-2xl mb-10">
            <h2 className="text-2xl lg:text-3xl font-bold text-white tracking-tight mb-3" style={{ textWrap: 'balance' }}>
              كل ما تحتاجه لتشغيل بوتاتك وحماية اشتراكاتك
            </h2>
            <p className="text-sm lg:text-base text-slate-400 leading-relaxed max-w-xl" style={{ textWrap: 'balance' }}>
              منصة مبنية للمطورين وأصحاب السيرفرات لتحكم دقيق في كل بوت وصلاحية واضحة لكل حساب.
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Wide card: Console */}
            <div className="lg:col-span-7 bg-[#11161F] border border-[#1F2735] rounded-xl overflow-hidden flex flex-col">
              <div className="p-6 lg:p-7">
                <div className="w-9 h-9 rounded-lg bg-blue-600/10 border border-blue-500/20 text-blue-400 flex items-center justify-center mb-4">
                  <Terminal className="w-5 h-5" />
                </div>
                <h3 className="text-lg font-semibold text-white mb-2">
                  وحدة تحكم حية مع سجل أوامر متكامل
                </h3>
                <p className="text-sm text-slate-400 leading-relaxed">
                  شغّل البوت أو أوقفه أو أعد تشغيله بنقرة واحدة، وتابع السجلات المصنّفة مع إمكانية إرسال الأوامر والبحث وتصفية الأخطاء مباشرة.
                </p>
              </div>
              <div className="mt-auto border-t border-[#1F2735] aspect-[16/9] lg:aspect-[16/7] bg-[#0A0D12] overflow-hidden">
                {!consoleImgFailed ? (
                  <img
                    src={CONSOLE_IMAGE}
                    alt="حاويات تشغيل بوتات ديسكورد"
                    referrerPolicy="no-referrer"
                    onError={() => setConsoleImgFailed(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-slate-500 text-xs">
                    حاويات معزولة لتشغيل البوتات
                  </div>
                )}
              </div>
            </div>

            {/* Narrow card: Subscription Lock */}
            <div className="lg:col-span-5 bg-[#11161F] border border-[#1F2735] rounded-xl overflow-hidden flex flex-col">
              <div className="p-6 lg:p-7">
                <div className="w-9 h-9 rounded-lg bg-blue-600/10 border border-blue-500/20 text-blue-400 flex items-center justify-center mb-4">
                  <Lock className="w-5 h-5" />
                </div>
                <h3 className="text-lg font-semibold text-white mb-2">
                  بوابة اشتراكات صارمة
                </h3>
                <p className="text-sm text-slate-400 leading-relaxed">
                  يُمنع أي حساب غير مشترك أو منتهي الصلاحية من الوصول إلى البوتات أو الملفات أو السجلات سواء عبر الواجهة أو عبر قاعدة البيانات.
                </p>
              </div>
              <div className="mt-auto border-t border-[#1F2735] aspect-[16/10] bg-[#0A0D12] overflow-hidden">
                {!securityImgFailed ? (
                  <img
                    src={SECURITY_IMAGE}
                    alt="وحدة حماية الصلاحيات والاشتراكات"
                    referrerPolicy="no-referrer"
                    onError={() => setSecurityImgFailed(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-slate-500 text-xs">
                    حماية الصلاحيات على مستوى الخادم
                  </div>
                )}
              </div>
            </div>

            {/* 3 crisp utility capability blocks */}
            <div className="lg:col-span-4 bg-[#11161F] border border-[#1F2735] rounded-xl p-6">
              <h3 className="text-base font-semibold text-white mb-2">محرر ملفات مدمج</h3>
              <p className="text-sm text-slate-400 leading-relaxed">
                أنشئ وعدّل ملفات JavaScript و TypeScript و Python و JSON داخل مساحة كل بوت مع حفظ فوري والتحقق من سلامة المسارات.
              </p>
            </div>
            <div className="lg:col-span-4 bg-[#11161F] border border-[#1F2735] rounded-xl p-6">
              <h3 className="text-base font-semibold text-white mb-2">متغيرات البيئة والتوكنات</h3>
              <p className="text-sm text-slate-400 leading-relaxed">
                إدارة منظمة لمتغيرات البيئة مثل DISCORD_TOKEN و PREFIX مع إخفاء بصري للقيم السرية ومنع تسربها للآخرين.
              </p>
            </div>
            <div className="lg:col-span-4 bg-[#11161F] border border-[#1F2735] rounded-xl p-6">
              <h3 className="text-base font-semibold text-white mb-2">لوحة إدارة شاملة</h3>
              <p className="text-sm text-slate-400 leading-relaxed">
                توليد أكواد تفعيل لمرة واحدة، مراجعة طلبات الاشتراك، تمديد الباقات، أو تعليق أي حساب فورياً من مكان واحد.
              </p>
            </div>
          </div>
        </section>

        {/* Pricing Plans & Comparison Matrix */}
        <section id="pricing" className="scroll-mt-16 max-w-[1200px] mx-auto px-5 py-16 border-t border-[#1F2735]">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 mb-10">
            <div className="max-w-xl">
              <h2 className="text-2xl lg:text-3xl font-bold text-white tracking-tight mb-3">
                باقات واضحة ومباشرة
              </h2>
              <p className="text-sm lg:text-base text-slate-400">
                اختر الباقة المناسبة لعدد بوتاتك. بعد تسجيل الدخول عبر ديسكورد يمكنك إرسال طلب أو التفعيل بكود.
              </p>
            </div>

            <div className="inline-flex items-center p-1 bg-[#11161F] border border-[#1F2735] rounded-lg self-start">
              <button
                type="button"
                onClick={() => setBillingCycle('monthly')}
                className={`px-4 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  billingCycle === 'monthly'
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                دفع شهري
              </button>
              <button
                type="button"
                onClick={() => setBillingCycle('yearly')}
                className={`px-4 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  billingCycle === 'yearly'
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                دفع سنوي
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5 mb-10">
            {plans.map((plan) => {
              const isFeatured = plan.id === 'pro';
              const monthlySar = getPlanMonthlySar(plan);
              const yearlySar = getPlanYearlySar(plan);
              const displayPrice =
                billingCycle === 'yearly' ? Math.round((yearlySar / 12) * 100) / 100 : monthlySar;
              const fmtSar = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(2));
              return (
                <div
                  key={plan.id}
                  className={`rounded-xl p-6 flex flex-col border transition-colors ${
                    isFeatured
                      ? 'bg-[#141B27] border-blue-500/50'
                      : 'bg-[#11161F] border-[#1F2735]'
                  }`}
                >
                  <div className="mb-5">
                    <div className="flex items-baseline justify-between gap-2 mb-1">
                      <h3 className="text-lg font-bold text-white">{plan.nameAr}</h3>
                      {isFeatured && (
                        <span className="text-xs font-medium text-blue-400">الأكثر اختياراً</span>
                      )}
                    </div>
                    <p className="text-xs text-slate-400">{plan.audienceAr}</p>
                  </div>

                  <div className="mb-6 pb-6 border-b border-[#1F2735]">
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-3xl font-bold text-white font-mono tabular-nums" dir="ltr">
                        {fmtSar(displayPrice)}
                      </span>
                      <span className="text-sm font-semibold text-blue-400">ر.س</span>
                      <span className="text-xs text-slate-400">/ شهرياً</span>
                    </div>
                    {billingCycle === 'yearly' && (
                      <p className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
                        {fmtSar(yearlySar)} ر.س سنوياً
                      </p>
                    )}
                  </div>

                  <dl className="space-y-3 text-sm mb-7 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-slate-400">عدد البوتات</dt>
                      <dd className="text-slate-100 font-mono tabular-nums">{plan.maxBots}</dd>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-slate-400">النسخ الاحتياطي</dt>
                      <dd className="text-slate-100">{plan.backupFrequencyAr}</dd>
                    </div>
                  </dl>

                  <button
                    type="button"
                    onClick={() => onSelectPlanIntent(plan.id)}
                    className={`w-full py-2.5 px-4 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                      isFeatured
                        ? 'bg-blue-600 hover:bg-blue-500 text-white'
                        : 'bg-[#171E2B] hover:bg-[#1E2738] text-slate-100 border border-[#263042]'
                    }`}
                  >
                    اطلب باقة {plan.nameAr}
                  </button>
                </div>
              );
            })}
          </div>

          {/* Comparison Table (dynamic plans, only bot count, backup, editor, support) */}
          <div className="bg-[#11161F] border border-[#1F2735] rounded-xl overflow-x-auto">
            <table className="w-full text-sm min-w-[600px]">
              <thead>
                <tr className="border-b border-[#1F2735] text-xs text-slate-400">
                  <th className="text-right font-medium px-5 py-3.5">المواصفة</th>
                  {plans.map((p) => (
                    <th
                      key={p.id}
                      className={`text-center font-medium px-4 py-3.5 ${p.id === 'pro' ? 'text-blue-400' : ''}`}
                    >
                      {p.nameAr}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1F2735]">
                <tr>
                  <td className="px-5 py-3 text-slate-300">عدد البوتات</td>
                  {plans.map((p) => (
                    <td
                      key={p.id}
                      className={`px-4 py-3 text-center font-mono tabular-nums ${p.id === 'pro' ? 'text-white' : 'text-slate-200'}`}
                    >
                      {p.maxBots}
                    </td>
                  ))}
                </tr>
                <tr>
                  <td className="px-5 py-3 text-slate-300">النسخ الاحتياطي</td>
                  {plans.map((p) => (
                    <td
                      key={p.id}
                      className={`px-4 py-3 text-center ${p.id === 'pro' ? 'text-white' : 'text-slate-200'}`}
                    >
                      {p.backupFrequencyAr}
                    </td>
                  ))}
                </tr>
                <tr>
                  <td className="px-5 py-3 text-slate-300">محرر ملفات + متغيرات بيئة</td>
                  {plans.map((p) => (
                    <td
                      key={p.id}
                      className={`px-4 py-3 text-center ${p.id === 'pro' ? 'text-white' : 'text-slate-200'}`}
                    >
                      مدعوم
                    </td>
                  ))}
                </tr>
                <tr>
                  <td className="px-5 py-3 text-slate-300">مستوى الدعم الفني</td>
                  {plans.map((p) => (
                    <td
                      key={p.id}
                      className={`px-4 py-3 text-center ${p.id === 'pro' ? 'text-white' : 'text-slate-300'}`}
                    >
                      {p.supportLevelAr}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        {/* How It Works */}
        <section id="workflow" className="scroll-mt-16 max-w-[1200px] mx-auto px-5 py-16 border-t border-[#1F2735]">
          <h2 className="text-2xl lg:text-3xl font-bold text-white tracking-tight mb-10">
            ثلاث خطوات لتفعيل حسابك وإطلاق بوتك
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="border-t border-[#1F2735] pt-5">
              <div className="flex items-center gap-2 text-blue-400 text-xs font-mono mb-3">
                <ShieldCheck className="w-4 h-4" />
                <span>01</span>
              </div>
              <h3 className="text-base font-semibold text-white mb-2">سجّل دخولك عبر ديسكورد</h3>
              <p className="text-sm text-slate-400 leading-relaxed">
                يتم التحقق من حساب ديسكورد الخاص بك وتوجيهك إلى بوابة الاشتراك مع عزل بياناتك تماماً.
              </p>
            </div>
            <div className="border-t border-[#1F2735] pt-5">
              <div className="flex items-center gap-2 text-blue-400 text-xs font-mono mb-3">
                <KeyRound className="w-4 h-4" />
                <span>02</span>
              </div>
              <h3 className="text-base font-semibold text-white mb-2">فعّل الاشتراك بالكود أو الطلب</h3>
              <p className="text-sm text-slate-400 leading-relaxed">
                أدخل كود التفعيل الصادر لك للتفعيل الفوري، أو أرسل طلب باقة ليتم تفعيله من قبل الإدارة.
              </p>
            </div>
            <div className="border-t border-[#1F2735] pt-5">
              <div className="flex items-center gap-2 text-blue-400 text-xs font-mono mb-3">
                <Server className="w-4 h-4" />
                <span>03</span>
              </div>
              <h3 className="text-base font-semibold text-white mb-2">أنشئ البوت وتحكم به</h3>
              <p className="text-sm text-slate-400 leading-relaxed">
                اختر بيئة التشغيل والقالب الجاهز، أضف التوكن في متغيرات البيئة، وأدر السجلات والملفات من لوحة التحكم.
              </p>
            </div>
          </div>
        </section>

        {/* FAQ */}
        <section id="faq" className="scroll-mt-16 max-w-[1200px] mx-auto px-5 py-16 border-t border-[#1F2735]">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            <div className="lg:col-span-4">
              <h2 className="text-2xl font-bold text-white tracking-tight mb-3">الأسئلة الشائعة</h2>
              <p className="text-sm text-slate-400 leading-relaxed">
                إجابات مباشرة حول نظام الاشتراك المغلق وآلية تشغيل البوتات على منصة <span dir="ltr" className="text-slate-200 font-medium">Q1 Host</span>.
              </p>
            </div>
            <div className="lg:col-span-8 divide-y divide-[#1F2735] border-y border-[#1F2735]">
              {FAQS.map((item, idx) => {
                const isOpen = openFaq === idx;
                return (
                  <div key={item.q}>
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      onClick={() => setOpenFaq(isOpen ? null : idx)}
                      className="w-full py-4 px-1 flex items-center justify-between gap-4 text-right text-sm lg:text-base font-medium text-slate-100 hover:text-white focus:outline-none focus-visible:text-blue-400 transition-colors cursor-pointer"
                    >
                      <span>{item.q}</span>
                      <ChevronDown
                        className={`w-4 h-4 text-slate-400 shrink-0 transition-transform duration-200 ${
                          isOpen ? 'rotate-180 text-blue-400' : ''
                        }`}
                      />
                    </button>
                    {isOpen && (
                      <p className="pb-4 px-1 text-sm text-slate-400 leading-relaxed">{item.a}</p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-[#1F2735] bg-[#0A0D12]">
        <div className="max-w-[1200px] mx-auto px-5 py-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
          <div className="flex items-center gap-3">
            <span className="text-sm font-semibold text-slate-200" dir="ltr">Q1 Host</span>
            <span aria-hidden="true">·</span>
            <span>منصة استضافة بوتات ديسكورد بالاشتراك</span>
            {onOpenStatus && (
              <>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={onOpenStatus}
                  className="inline-flex items-center gap-1.5 text-emerald-400 hover:text-emerald-300 font-medium cursor-pointer"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                  <span>حالة الخوادم</span>
                </button>
              </>
            )}
          </div>
          <span>© 2026 <span dir="ltr">Q1 Host</span>. جميع الحقوق محفوظة.</span>
        </div>
      </footer>
    </div>
  );
}
