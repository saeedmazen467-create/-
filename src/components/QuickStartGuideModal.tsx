import { useState } from 'react';
import { CheckCircle2, KeyRound, Play, Sparkles, UploadCloud, X } from 'lucide-react';

const STEPS = [
  {
    icon: UploadCloud,
    title: '1. أنشئ لوحة بوت أو استورد ملف ZIP',
    desc: 'اضغط «إنشاء لوحة بوت جديدة» أو «استيراد مشروع ZIP» لرفع ملفات بوتك مباشرة (نتخطى مجلد node_modules تلقائياً).',
  },
  {
    icon: KeyRound,
    title: '2. أضف توكن البوت بأمان',
    desc: 'افتح تبويب «الأسرار والتوكن (.env)» وأضف DISCORD_TOKEN. التوكن مشفّر ومحمي ولا يظهر في السجلات أو للذكاء الاصطناعي.',
  },
  {
    icon: Play,
    title: '3. ثبّت المكتبات وشغّل البوت',
    desc: 'اضغط «تثبيت المكتبات» عند الحاجة ثم زر «تشغيل». يمكنك متابعة استهلاك الرام وسجل التشغيل المباشر لحظياً.',
  },
  {
    icon: Sparkles,
    title: '4. استخدم الذكاء الاصطناعي والنسخ الاحتياطي',
    desc: 'عند أي عطل اضغط «حل المشكلة الآن»، واستفد من مولد الأوامر والنسخ الاحتياطي اليومي التلقائي لحماية ملفاتك.',
  },
];

export function QuickStartGuideModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [step, setStep] = useState(0);
  if (!open) return null;
  const current = STEPS[step];
  const Icon = current.icon;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-lg bg-[#0E131D] border border-[#1E2534] rounded-2xl overflow-hidden shadow-2xl">
        <div className="px-6 py-4 border-b border-[#1E2534] flex items-center justify-between">
          <h2 className="text-base font-bold text-white">دليل البداية السريعة — Q1 Host</h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg border border-[#242E42] text-slate-300 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          <div className="flex items-center gap-2">
            {STEPS.map((_, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => setStep(idx)}
                className={`h-1.5 flex-1 rounded-full cursor-pointer transition-colors ${
                  idx <= step ? 'bg-blue-500' : 'bg-[#1E2534]'
                }`}
                aria-label={`الخطوة ${idx + 1}`}
              />
            ))}
          </div>

          <div className="p-5 rounded-xl bg-[#090C12] border border-[#1E2534] space-y-3">
            <div className="w-10 h-10 rounded-xl bg-blue-600/15 border border-blue-500/30 text-blue-400 flex items-center justify-center">
              <Icon className="w-5 h-5" />
            </div>
            <h3 className="text-base font-bold text-white">{current.title}</h3>
            <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">{current.desc}</p>
          </div>

          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              disabled={step === 0}
              onClick={() => setStep((s) => Math.max(0, s - 1))}
              className="px-4 py-2 rounded-lg border border-[#242E42] text-xs text-slate-300 disabled:opacity-40 cursor-pointer"
            >
              السابق
            </button>
            {step < STEPS.length - 1 ? (
              <button
                type="button"
                onClick={() => setStep((s) => Math.min(STEPS.length - 1, s + 1))}
                className="px-5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white cursor-pointer"
              >
                التالي
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  try {
                    localStorage.setItem('q1_guide_seen', '1');
                  } catch {
                    // ignore
                  }
                  onClose();
                }}
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>فهمت، لنبدأ!</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
