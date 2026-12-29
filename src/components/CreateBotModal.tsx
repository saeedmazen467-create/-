import { useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import type { BotRuntime, BotTemplate, SubscriptionDoc } from '../types/hosting';
import {
  canCreateBot,
  formatRamMb,
  getDefaultStartCommand,
  RUNTIME_LABELS,
  TEMPLATE_LABELS,
  validateBotName,
} from '../utils/hostingLogic';

interface CreateBotModalProps {
  isOpen: boolean;
  onClose: () => void;
  subscription: SubscriptionDoc | null;
  isAdmin: boolean;
  currentBotCount: number;
  usedRamMb: number;
  onCreate: (payload: {
    name: string;
    description: string;
    runtime: BotRuntime;
    template: BotTemplate;
    clientId: string;
    startCommand: string;
    ramLimitMb: number;
    cpuLimitPct: number;
    autoRestart: boolean;
  }) => Promise<void>;
}

const RAM_OPTIONS = [256, 512, 1024, 2048, 4096];

export function CreateBotModal({
  isOpen,
  onClose,
  subscription,
  isAdmin,
  currentBotCount,
  usedRamMb,
  onCreate,
}: CreateBotModalProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [runtime, setRuntime] = useState<BotRuntime>('nodejs20');
  const [template, setTemplate] = useState<BotTemplate>('moderation');
  const [clientId, setClientId] = useState('');
  const [startCommand, setStartCommand] = useState('node bot.js');
  const [ramLimitMb, setRamLimitMb] = useState(512);
  const [autoRestart, setAutoRestart] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const remainingRam = subscription ? Math.max(0, subscription.maxRamMb - usedRamMb) : 16384;
  const maxCpu = subscription?.planId === 'enterprise' ? 200 : subscription?.planId === 'pro' ? 150 : 100;

  const handleRuntimeChange = (next: BotRuntime) => {
    setRuntime(next);
    setStartCommand(getDefaultStartCommand(next));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const nameErr = validateBotName(name);
    if (nameErr) {
      setError(nameErr);
      return;
    }

    const quota = canCreateBot(subscription, isAdmin, currentBotCount, ramLimitMb, usedRamMb);
    if (!quota.allowed) {
      setError(quota.reason || 'تجاوزت حدود الباقة المتاحة.');
      return;
    }

    setSubmitting(true);
    try {
      await onCreate({
        name,
        description,
        runtime,
        template,
        clientId,
        startCommand,
        ramLimitMb,
        cpuLimitPct: maxCpu,
        autoRestart,
      });
      setName('');
      setDescription('');
      setClientId('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إنشاء البوت.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-bot-title"
    >
      <div className="bg-[#11161F] border border-[#1F2735] rounded-xl w-full max-w-xl max-h-[90vh] overflow-y-auto">
        <div className="px-6 py-4 border-b border-[#1F2735] flex items-center justify-between gap-4 sticky top-0 bg-[#11161F]">
          <h2 id="create-bot-title" className="text-base font-bold text-white">
            إنشاء بوت ديسكورد جديد
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق نافذة إنشاء البوت"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-[#171E2B] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="bot-name" className="block text-xs font-medium text-slate-300 mb-1.5">
                اسم البوت
              </label>
              <input
                id="bot-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={60}
                placeholder="مثال: Shield Guard"
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#0A0D12] border border-[#1F2735] focus:border-blue-500 focus:outline-none text-sm text-white placeholder:text-slate-600"
              />
            </div>

            <div>
              <label htmlFor="bot-client-id" className="block text-xs font-medium text-slate-300 mb-1.5">
                Client ID (اختياري)
              </label>
              <input
                id="bot-client-id"
                type="text"
                dir="ltr"
                value={clientId}
                onChange={(e) => setClientId(e.target.value.replace(/[^\d]/g, ''))}
                maxLength={22}
                placeholder="123456789012345678"
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#0A0D12] border border-[#1F2735] focus:border-blue-500 focus:outline-none text-sm font-mono text-white placeholder:text-slate-600"
              />
            </div>
          </div>

          <div>
            <label htmlFor="bot-desc" className="block text-xs font-medium text-slate-300 mb-1.5">
              وصف مختصر
            </label>
            <input
              id="bot-desc"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={240}
              placeholder="بوت حماية وإشراف تلقائي على السيرفر"
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#0A0D12] border border-[#1F2735] focus:border-blue-500 focus:outline-none text-sm text-white placeholder:text-slate-600"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="bot-runtime" className="block text-xs font-medium text-slate-300 mb-1.5">
                بيئة التشغيل
              </label>
              <select
                id="bot-runtime"
                value={runtime}
                onChange={(e) => handleRuntimeChange(e.target.value as BotRuntime)}
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#0A0D12] border border-[#1F2735] focus:border-blue-500 focus:outline-none text-sm text-white"
              >
                {(Object.keys(RUNTIME_LABELS) as BotRuntime[]).map((rt) => (
                  <option key={rt} value={rt}>
                    {RUNTIME_LABELS[rt]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="bot-template" className="block text-xs font-medium text-slate-300 mb-1.5">
                القالب الجاهز
              </label>
              <select
                id="bot-template"
                value={template}
                onChange={(e) => setTemplate(e.target.value as BotTemplate)}
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#0A0D12] border border-[#1F2735] focus:border-blue-500 focus:outline-none text-sm text-white"
              >
                {(Object.keys(TEMPLATE_LABELS) as BotTemplate[]).map((tpl) => (
                  <option key={tpl} value={tpl}>
                    {TEMPLATE_LABELS[tpl]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="bot-ram" className="block text-xs font-medium text-slate-300 mb-1.5">
                الذاكرة المخصصة (RAM)
                {!isAdmin && (
                  <span className="text-slate-500 mr-1.5 font-mono" dir="ltr">
                    (متبقي {formatRamMb(remainingRam)})
                  </span>
                )}
              </label>
              <select
                id="bot-ram"
                value={ramLimitMb}
                onChange={(e) => setRamLimitMb(Number(e.target.value))}
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#0A0D12] border border-[#1F2735] focus:border-blue-500 focus:outline-none text-sm font-mono text-white"
                dir="ltr"
              >
                {RAM_OPTIONS.map((mb) => (
                  <option key={mb} value={mb}>
                    {formatRamMb(mb)}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="bot-start-cmd" className="block text-xs font-medium text-slate-300 mb-1.5">
                أمر التشغيل الرئيسي
              </label>
              <input
                id="bot-start-cmd"
                type="text"
                dir="ltr"
                value={startCommand}
                onChange={(e) => setStartCommand(e.target.value)}
                maxLength={120}
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#0A0D12] border border-[#1F2735] focus:border-blue-500 focus:outline-none text-sm font-mono text-white"
              />
            </div>
          </div>

          <label className="flex items-center gap-2.5 text-sm text-slate-300 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={autoRestart}
              onChange={(e) => setAutoRestart(e.target.checked)}
              className="w-4 h-4 rounded accent-blue-600"
            />
            <span>إعادة التشغيل التلقائي عند توقف العملية</span>
          </label>

          {error && (
            <div
              role="alert"
              className="p-3 rounded-lg bg-red-500/10 border border-red-500/25 text-xs text-red-300"
            >
              {error}
            </div>
          )}

          <div className="pt-3 border-t border-[#1F2735] flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-[#1F2735] text-sm text-slate-300 hover:bg-[#171E2B] cursor-pointer"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-sm font-medium text-white cursor-pointer"
            >
              {submitting ? 'جاري الإنشاء...' : 'إنشاء وتجهيز البوت'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
