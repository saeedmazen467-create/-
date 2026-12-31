import { useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Clock,
  CreditCard,
  ExternalLink,
  KeyRound,
  Lock,
  LogOut,
  Send,
  ShieldAlert,
} from 'lucide-react';
import type {
  BillingCycle,
  BillingInvoiceDoc,
  DiscordUserProfile,
  PlanId,
  PlanSpec,
  SubscriptionDoc,
  SubscriptionRequestDoc,
} from '../types/hosting';
import {
  getTimestampMillis,
  isValidActivationCodeFormat,
  normalizeActivationCode,
} from '../utils/hostingLogic';
import {
  createBillingCheckoutApi,
  redeemCodeApi,
  submitSubscriptionRequestApi,
} from '../services/apiClient';

interface SubscriptionGateProps {
  user: DiscordUserProfile;
  plans: PlanSpec[];
  subscription: SubscriptionDoc | null;
  requests: SubscriptionRequestDoc[];
  preferredPlanId: PlanId;
  onRefresh: () => Promise<void>;
  onSignOut: () => void;
}

export function SubscriptionGate({
  user,
  plans,
  subscription,
  requests,
  preferredPlanId,
  onRefresh,
  onSignOut,
}: SubscriptionGateProps) {
  const [codeInput, setCodeInput] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [redeemFeedback, setRedeemFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [selectedPlan, setSelectedPlan] = useState<PlanId>(preferredPlanId);
  const [billingCycle, setBillingCycle] = useState<BillingCycle>('monthly');
  const [note, setNote] = useState('');
  const [submittingReq, setSubmittingReq] = useState(false);
  const [reqFeedback, setReqFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [createdInvoice, setCreatedInvoice] = useState<BillingInvoiceDoc | null>(null);

  const expiresMs = getTimestampMillis(subscription?.expiresAt);
  const isExpired = Boolean(subscription && expiresMs && expiresMs <= Date.now());
  const isSuspended = subscription?.status === 'suspended';

  const getPlanName = (planId: PlanId) => plans.find((p) => p.id === planId)?.nameAr || planId;

  const statusHeadline = isSuspended
    ? 'تم إلغاء أو تعليق اشتراكك'
    : isExpired
      ? 'انتهت صلاحية اشتراكك'
      : 'لوحة التحكم مغلقة — يلزم اشتراك نشط';

  const statusDesc = isSuspended
    ? 'تم إيقاف الوصول إلى لوحة تحكم البوتات من قبل الإدارة. يرجى التواصل مع الإدارة لتجديد الاشتراك أو تفعيل كود جديد.'
    : isExpired
      ? 'انتهت مدة الباقة السابقة. أرسل طلب تجديد للإدارة أو فعّل كود اشتراك لاستعادة الدخول الكامل.'
      : 'تم تسجيل دخولك عبر ديسكورد بنجاح، لكن لا يوجد اشتراك نشط مسجل لحسابك حالياً. أرسل طلباً للإدارة أو أدخل كود تفعيل.';

  const hasPendingRequest = requests.some((r) => r.status === 'pending');

  const handleRedeem = async (e: FormEvent) => {
    e.preventDefault();
    setRedeemFeedback(null);
    const cleaned = normalizeActivationCode(codeInput);
    if (!isValidActivationCodeFormat(cleaned)) {
      setRedeemFeedback({
        type: 'err',
        text: 'يرجى إدخال كود تفعيل صحيح (مثال: MADAR-PRO-ABCD-1234).',
      });
      return;
    }

    setRedeeming(true);
    try {
      const result = await redeemCodeApi(cleaned);
      setCodeInput('');
      setRedeemFeedback({
        type: 'ok',
        text: `تم تفعيل باقة ${getPlanName(result.planId)} لمدة ${result.durationDays} يوم. جاري فتح لوحة التحكم...`,
      });
      await onRefresh();
    } catch (error) {
      setRedeemFeedback({
        type: 'err',
        text: error instanceof Error ? error.message : 'تعذر تفعيل الكود. تحقق من صحته وحاول مجدداً.',
      });
    } finally {
      setRedeeming(false);
    }
  };

  const handleRequestSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setReqFeedback(null);

    setSubmittingReq(true);
    try {
      await submitSubscriptionRequestApi({
        planId: selectedPlan,
        billingCycle,
        requestType: isExpired ? 'renew' : 'new',
        note,
      });
      setNote('');
      setReqFeedback({
        type: 'ok',
        text: 'تم إرسال طلب الاشتراك للإدارة بنجاح. سيظهر حسابك وصورتك وآيدي ديسكورد لديك في لوحة الإدارة للمراجعة والتفعيل.',
      });
      await onRefresh();
    } catch (error) {
      setReqFeedback({
        type: 'err',
        text: error instanceof Error ? error.message : 'حدث خطأ أثناء إرسال الطلب.',
      });
    } finally {
      setSubmittingReq(false);
    }
  };

  const handleInstantCheckout = async () => {
    setReqFeedback(null);
    setCreatedInvoice(null);
    setCheckoutBusy(true);
    try {
      const res = await createBillingCheckoutApi({
        planId: selectedPlan,
        billingCycle,
        type: isExpired ? 'renew' : 'new',
      });
      setCreatedInvoice(res.invoice);
      if (res.checkoutUrl && /^https?:\/\//i.test(res.checkoutUrl)) {
        window.location.href = res.checkoutUrl;
        return;
      }
      setReqFeedback({
        type: 'ok',
        text: `تم إنشاء الطلب رقم ${res.invoice.orderNumber} والفاتورة بنجاح. فعّل مفتاح متجر Zero (ZERO_API_KEY) في .env للتحويل التلقائي لصفحة الدفع، أو افتح الفاتورة بالأسفل.`,
      });
    } catch (error) {
      setReqFeedback({
        type: 'err',
        text: error instanceof Error ? error.message : 'تعذر إنشاء رابط الدفع الآن.',
      });
    } finally {
      setCheckoutBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0A0D12] text-slate-100 flex flex-col">
      <header className="border-b border-[#1F2735] bg-[#0A0D12]">
        <div className="max-w-[1100px] mx-auto px-5 h-16 flex items-center justify-between gap-4">
          <span className="text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0" dir="ltr">
            Q1 Host
          </span>
          <div className="flex items-center gap-3">
            <img
              src={user.avatarUrl}
              alt={user.globalName}
              className="w-7 h-7 rounded-full border border-[#283246] object-cover"
              referrerPolicy="no-referrer"
            />
            <span className="hidden sm:inline text-xs text-slate-300 font-mono" dir="ltr">
              @{user.username}
            </span>
            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#1F2735] bg-[#11161F] hover:bg-[#171E2B] text-xs font-medium text-slate-200 transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>تسجيل الخروج</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1100px] w-full mx-auto px-5 py-10 lg:py-14">
        {/* Status Banner */}
        <div className="bg-[#11161F] border border-[#1F2735] rounded-xl p-6 lg:p-8 mb-8 flex flex-col sm:flex-row items-start gap-5">
          <img
            src={user.avatarUrl}
            alt={user.globalName}
            className="w-14 h-14 rounded-full border border-[#283246] object-cover shrink-0"
            referrerPolicy="no-referrer"
          />
          <div className="flex-1">
            <div className="flex items-center gap-2 mb-1.5">
              {isSuspended || isExpired ? (
                <ShieldAlert className="w-5 h-5 text-amber-400 shrink-0" />
              ) : (
                <Lock className="w-5 h-5 text-blue-400 shrink-0" />
              )}
              <h1 className="text-xl lg:text-2xl font-bold text-white">{statusHeadline}</h1>
            </div>
            <p className="text-sm text-slate-400 leading-relaxed max-w-2xl">{statusDesc}</p>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span>{user.globalName}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono" dir="ltr">@{user.username}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono text-slate-400" dir="ltr">
                ID: {user.discordId}
              </span>
            </div>
          </div>
        </div>

        {/* Two-column Action Workspace */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 mb-8">
          {/* Redeem Activation Code */}
          <section className="lg:col-span-5 bg-[#11161F] border border-[#1F2735] rounded-xl p-6 flex flex-col">
            <div className="flex items-center gap-2.5 mb-3">
              <KeyRound className="w-5 h-5 text-blue-400" />
              <h2 className="text-base font-semibold text-white">تفعيل بكود اشتراك</h2>
            </div>
            <p className="text-sm text-slate-400 leading-relaxed mb-5">
              إذا حصلت على كود تفعيل من الإدارة، أدخله هنا ليتم فتح لوحة تحكم البوتات فوراً.
            </p>

            <form onSubmit={handleRedeem} className="space-y-4 mt-auto">
              <div>
                <label htmlFor="activation-code-input" className="block text-xs font-medium text-slate-300 mb-1.5">
                  كود التفعيل
                </label>
                <input
                  id="activation-code-input"
                  type="text"
                  dir="ltr"
                  value={codeInput}
                  onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
                  placeholder="MADAR-PRO-XXXX-XXXX"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#0A0D12] border border-[#1F2735] focus:border-blue-500 focus:outline-none text-sm font-mono text-white placeholder:text-slate-600"
                />
              </div>

              {redeemFeedback && (
                <div
                  role="alert"
                  className={`p-3 rounded-lg text-xs leading-relaxed border ${
                    redeemFeedback.type === 'ok'
                      ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
                      : 'bg-red-500/10 border-red-500/25 text-red-300'
                  }`}
                >
                  {redeemFeedback.text}
                </div>
              )}

              <button
                type="submit"
                disabled={redeeming}
                className="w-full py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-sm font-medium transition-colors cursor-pointer"
              >
                {redeeming ? 'جاري التحقق والتفعيل...' : 'تفعيل الاشتراك الآن'}
              </button>
            </form>
          </section>

          {/* Request Subscription */}
          <section className="lg:col-span-7 bg-[#11161F] border border-[#1F2735] rounded-xl p-6">
            <div className="flex items-center justify-between gap-3 mb-3">
              <div className="flex items-center gap-2.5">
                <Send className="w-5 h-5 text-blue-400" />
                <h2 className="text-base font-semibold text-white">إرسال طلب اشتراك للإدارة</h2>
              </div>
              {hasPendingRequest && (
                <span className="text-xs text-amber-400 inline-flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5" />
                  لديك طلب قيد المراجعة
                </span>
              )}
            </div>
            <p className="text-sm text-slate-400 mb-5">
              اختر الباقة والمدة المناسبة وسيتم تفعيل اشتراكك مباشرة على حساب ديسكورد الحالي بعد مراجعة الإدارة.
            </p>

            <form onSubmit={handleRequestSubmit} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {plans.map((plan) => {
                  const active = selectedPlan === plan.id;
                  return (
                    <button
                      key={plan.id}
                      type="button"
                      onClick={() => setSelectedPlan(plan.id)}
                      className={`text-right p-3.5 rounded-lg border transition-colors cursor-pointer ${
                        active
                          ? 'bg-blue-600/10 border-blue-500 text-white'
                          : 'bg-[#0A0D12] border-[#1F2735] text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      <p className="text-sm font-semibold mb-0.5">{plan.nameAr}</p>
                      <p className="text-xs text-slate-400">
                        {plan.maxBots} بوتات · {plan.backupFrequencyAr}
                      </p>
                      <p className="text-xs text-blue-400 font-mono tabular-nums mt-1.5">
                        {(Math.round(plan.priceMonthlyUsd * 3.75 * 100) / 100).toFixed(2)} ر.س / شهر
                      </p>
                    </button>
                  );
                })}
              </div>

              <div>
                <label htmlFor="req-cycle" className="block text-xs font-medium text-slate-300 mb-1.5">
                  مدة الاشتراك
                </label>
                <select
                  id="req-cycle"
                  value={billingCycle}
                  onChange={(e) => setBillingCycle(e.target.value as BillingCycle)}
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#0A0D12] border border-[#1F2735] focus:border-blue-500 focus:outline-none text-sm text-white"
                >
                  <option value="monthly">شهري (30 يوم)</option>
                  <option value="quarterly">ربع سنوي (90 يوم)</option>
                  <option value="yearly">سنوي (365 يوم)</option>
                </select>
              </div>

              <div>
                <label htmlFor="req-note" className="block text-xs font-medium text-slate-300 mb-1.5">
                  ملاحظات إضافية (اختياري)
                </label>
                <textarea
                  id="req-note"
                  rows={2}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  maxLength={500}
                  placeholder="عدد البوتات المتوقع أو أي تفاصيل إضافية..."
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#0A0D12] border border-[#1F2735] focus:border-blue-500 focus:outline-none text-sm text-white placeholder:text-slate-600 resize-none"
                />
              </div>

              {reqFeedback && (
                <div
                  role="alert"
                  className={`p-3 rounded-lg text-xs leading-relaxed border flex items-center gap-2 ${
                    reqFeedback.type === 'ok'
                      ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
                      : 'bg-red-500/10 border-red-500/25 text-red-300'
                  }`}
                >
                  {reqFeedback.type === 'ok' && <CheckCircle2 className="w-4 h-4 shrink-0" />}
                  <span>{reqFeedback.text}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={checkoutBusy}
                  onClick={() => void handleInstantCheckout()}
                  className="inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-lg bg-[#16A34A] hover:bg-[#15803D] disabled:opacity-60 text-white text-sm font-semibold transition-colors cursor-pointer"
                >
                  <CreditCard className="w-4 h-4" />
                  <span>
                    {checkoutBusy
                      ? 'جاري تجهيز رابط الدفع...'
                      : isExpired
                        ? 'سداد وتجديد الباقة الآن'
                        : 'اشترك وادفع الآن'}
                  </span>
                </button>
                <button
                  type="submit"
                  disabled={submittingReq}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-[#171E2B] hover:bg-[#1E2738] border border-[#2A3548] disabled:opacity-60 text-slate-200 text-sm font-medium transition-colors cursor-pointer"
                >
                  <span>{submittingReq ? 'جاري الإرسال...' : 'إرسال طلب يدوي للإدارة'}</span>
                </button>
              </div>

              {createdInvoice && (
                <div className="p-3.5 rounded-lg bg-[#0A0D12] border border-blue-500/35 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div>
                    <p className="font-semibold text-white">
                      رقم الطلب: <span className="font-mono text-blue-300" dir="ltr">{createdInvoice.orderNumber}</span>
                    </p>
                    <p className="text-slate-400 mt-0.5">
                      المبلغ: <span className="font-mono text-emerald-300" dir="ltr">{createdInvoice.displayAmount.toFixed(2)} {createdInvoice.currency === 'SAR' ? 'ر.س' : '$'}</span>
                    </p>
                  </div>
                  <a
                    href={createdInvoice.invoiceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>عرض الفاتورة</span>
                  </a>
                </div>
              )}
            </form>
          </section>
        </div>

        {/* Request History */}
        {requests.length > 0 && (
          <section className="bg-[#11161F] border border-[#1F2735] rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-[#1F2735]">
              <h2 className="text-sm font-semibold text-white">سجل طلباتك السابقة</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-[560px]">
                <thead>
                  <tr className="border-b border-[#1F2735] text-xs text-slate-400">
                    <th className="text-right font-medium px-6 py-3">الباقة</th>
                    <th className="text-right font-medium px-4 py-3">المدة</th>
                    <th className="text-right font-medium px-4 py-3">الحالة</th>
                    <th className="text-right font-medium px-6 py-3">رد الإدارة</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1F2735]">
                  {requests.map((r) => (
                    <tr key={r.id}>
                      <td className="px-6 py-3 text-slate-100 font-medium">{getPlanName(r.planId)}</td>
                      <td className="px-4 py-3 text-slate-400">
                        {r.billingCycle === 'yearly'
                          ? 'سنوي'
                          : r.billingCycle === 'quarterly'
                            ? 'ربع سنوي'
                            : 'شهري'}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={
                            r.status === 'approved'
                              ? 'text-emerald-400'
                              : r.status === 'rejected'
                                ? 'text-red-400'
                                : 'text-amber-400'
                          }
                        >
                          {r.status === 'approved'
                            ? 'مقبول ومفعّل'
                            : r.status === 'rejected'
                              ? 'مرفوض'
                              : 'قيد المراجعة'}
                        </span>
                      </td>
                      <td className="px-6 py-3 text-slate-400 text-xs">{r.adminNote || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
