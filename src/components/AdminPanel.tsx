import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  ArrowLeftRight,
  Ban,
  BarChart3,
  Check,
  Copy,
  ExternalLink,
  Eye,
  KeyRound,
  PackageCheck,
  Play,
  Plus,
  RotateCw,
  Search,
  Server,
  Shield,
  Square,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import type {
  AdminBotGuildsInfo,
  AdminBotInspectResponse,
  AdminBotWithOwner,
  AdminOverviewResponse,
  AdminUserSummary,
  BillingInvoiceDoc,
  DiscordUserProfile,
  PlanId,
  PlanSpec,
} from '../types/hosting';
import {
  decodeDiscordFlags,
  getPremiumTypeLabel,
  isValidDiscordSnowflake,
  OWNER_DISCORD_ID,
} from '../utils/accessControl';
import { getPlanMonthlySar, getPlanYearlySar, getRemainingDays, RUNTIME_LABELS } from '../utils/hostingLogic';
import {
  addAdminStaffApi,
  adminActivateSubscriptionApi,
  adminBanUserApi,
  adminBotPowerApi,
  adminCancelSubscriptionApi,
  adminDeleteBotApi,
  adminDeleteCodeApi,
  adminFetchAllBotsGuildsApi,
  adminFetchInvoicesApi,
  adminGenerateCodeApi,
  adminInspectBotApi,
  adminMarkInvoicePaidApi,
  adminRequestPaymentDmApi,
  adminReviewRequestApi,
  adminSendInvoiceReminderApi,
  adminUnbanUserApi,
  fetchAdminOverview,
  removeAdminStaffApi,
  transferBotOwnershipApi,
  updateAdminPlan,
} from '../services/apiClient';
import { AdminExtrasPanel } from './AdminExtrasPanel';

type AdminTab = 'overview' | 'bots' | 'clients' | 'plans' | 'staff' | 'bans' | 'requests' | 'reports';

interface AdminPanelProps {
  currentUser: DiscordUserProfile;
  isOwner: boolean;
  liveSyncTick?: number;
  liveTicketsTick?: number;
  onPlansChanged: (plans: PlanSpec[]) => void;
  onRefreshOwnBots: () => Promise<void>;
}

function formatDateAr(ms: number | null | undefined): string {
  if (!ms) return '—';
  try {
    return new Date(ms).toLocaleString('ar-SA', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '—';
  }
}

export function AdminPanel({
  currentUser,
  isOwner,
  liveSyncTick = 0,
  liveTicketsTick = 0,
  onPlansChanged,
  onRefreshOwnBots,
}: AdminPanelProps) {
  const [tab, setTab] = useState<AdminTab>('overview');
  const [data, setData] = useState<AdminOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Filters
  const [botSearch, setBotSearch] = useState('');
  const [botOnlineOnly, setBotOnlineOnly] = useState(false);
  const [clientSearch, setClientSearch] = useState('');

  // Live Discord guilds map for bots
  const [guildsByBotId, setGuildsByBotId] = useState<Record<string, AdminBotGuildsInfo>>({});
  const [loadingGuilds, setLoadingGuilds] = useState(false);

  // Dossier & Inspect modals
  const [dossierUser, setDossierUser] = useState<AdminUserSummary | null>(null);
  const [inspectBot, setInspectBot] = useState<AdminBotInspectResponse | null>(null);
  const [transferBot, setTransferBot] = useState<AdminBotWithOwner | null>(null);
  const [transferTargetId, setTransferTargetId] = useState('');

  // Manual subscription activation form
  const [subTargetId, setSubTargetId] = useState('');
  const [subPlanId, setSubPlanId] = useState<PlanId>('pro');
  const [subDays, setSubDays] = useState(30);
  const [subMaxBots, setSubMaxBots] = useState(6);
  const [subAllowTemplates, setSubAllowTemplates] = useState(false);
  const [subExtend, setSubExtend] = useState(true);

  // Staff management form (Owner only)
  const [staffIdInput, setStaffIdInput] = useState('');
  const [staffNoteInput, setStaffNoteInput] = useState('');

  // Ban form
  const [banIdInput, setBanIdInput] = useState('');
  const [banReasonInput, setBanReasonInput] = useState('');

  // Plans draft editor
  const [planDrafts, setPlanDrafts] = useState<Record<PlanId, PlanSpec> | null>(null);
  const [savingPlanId, setSavingPlanId] = useState<PlanId | null>(null);

  // Code generation (single or batch, custom bot count, templates toggle)
  const [codePlanId, setCodePlanId] = useState<PlanId>('pro');
  const [codeMaxBots, setCodeMaxBots] = useState(6);
  const [codeDays, setCodeDays] = useState(30);
  const [codeQuantity, setCodeQuantity] = useState(1);
  const [codeAllowTemplates, setCodeAllowTemplates] = useState(false);
  const [codeNote, setCodeNote] = useState('');
  const [lastBatchCodes, setLastBatchCodes] = useState<string[]>([]);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadOverview = useCallback(async (silent = false) => {
    try {
      const ov = await fetchAdminOverview();
      setData(ov);
      if (!silent) {
        const map = {} as Record<PlanId, PlanSpec>;
        for (const p of ov.plans) {
          map[p.id] = {
            ...p,
            priceMonthlySar: getPlanMonthlySar(p),
            priceYearlySar: getPlanYearlySar(p),
          };
        }
        setPlanDrafts(map);
      }
    } catch (err) {
      if (!silent) {
        setNotice({
          type: 'err',
          text: err instanceof Error ? err.message : 'تعذر تحميل بيانات لوحة الإدارة.',
        });
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  const loadGuilds = useCallback(async (force = false) => {
    setLoadingGuilds(true);
    try {
      const res = await adminFetchAllBotsGuildsApi(force);
      setGuildsByBotId(res.guildsByBotId || {});
    } catch {
      // handled gracefully per-bot
    } finally {
      setLoadingGuilds(false);
    }
  }, []);

  const [adminInvoices, setAdminInvoices] = useState<BillingInvoiceDoc[]>([]);

  const loadInvoices = useCallback(async () => {
    try {
      const res = await adminFetchInvoicesApi();
      setAdminInvoices(res.invoices);
    } catch {
      // handled gracefully
    }
  }, []);

  useEffect(() => {
    void loadOverview(false);
    void loadGuilds(false);
    void loadInvoices();
  }, [loadOverview, loadGuilds, loadInvoices]);

  useEffect(() => {
    if (liveSyncTick > 0) {
      void loadOverview(true);
      void loadInvoices();
    }
  }, [liveSyncTick, loadOverview, loadInvoices]);

  const showOk = (text: string) => setNotice({ type: 'ok', text });
  const showErr = (err: unknown, fallback: string) =>
    setNotice({ type: 'err', text: err instanceof Error ? err.message : fallback });

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      // clipboard unavailable
    }
  };

  const getPlanName = (planId: PlanId) =>
    data?.plans.find((p) => p.id === planId)?.nameAr || planId;

  const handleBotPower = async (bot: AdminBotWithOwner, action: 'start' | 'stop' | 'restart') => {
    setBusy(true);
    try {
      await adminBotPowerApi(bot.id, action);
      showOk(
        action === 'stop'
          ? `تم إيقاف البوت "${bot.name}".`
          : action === 'restart'
            ? `تمت إعادة تشغيل البوت "${bot.name}".`
            : `تم تشغيل البوت "${bot.name}".`,
      );
      await loadOverview();
      if (bot.ownerId === currentUser.discordId) await onRefreshOwnBots();
      if (inspectBot && inspectBot.bot.id === bot.id) {
        const refreshed = await adminInspectBotApi(bot.id);
        setInspectBot(refreshed);
      }
    } catch (err) {
      showErr(err, 'تعذر تنفيذ أمر التشغيل.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteBot = async (bot: AdminBotWithOwner) => {
    setBusy(true);
    try {
      await adminDeleteBotApi(bot.id);
      showOk(`تم حذف البوت "${bot.name}" وملفاته.`);
      if (inspectBot?.bot.id === bot.id) setInspectBot(null);
      await loadOverview();
      if (bot.ownerId === currentUser.discordId) await onRefreshOwnBots();
    } catch (err) {
      showErr(err, 'تعذر حذف البوت.');
    } finally {
      setBusy(false);
    }
  };

  const handleInspectBot = async (botId: string) => {
    setBusy(true);
    try {
      const info = await adminInspectBotApi(botId);
      setInspectBot(info);
    } catch (err) {
      showErr(err, 'تعذر فحص ملفات البوت.');
    } finally {
      setBusy(false);
    }
  };

  const handleTransferBot = async (e: FormEvent) => {
    e.preventDefault();
    if (!transferBot) return;
    const clean = transferTargetId.trim();
    if (!isValidDiscordSnowflake(clean)) {
      setNotice({ type: 'err', text: 'يرجى إدخال Discord ID صحيح (17 إلى 20 رقماً).' });
      return;
    }
    setBusy(true);
    try {
      const prevOwner = transferBot.ownerId;
      await transferBotOwnershipApi(transferBot.id, clean);
      showOk(`تم نقل ملكية البوت "${transferBot.name}" إلى ${clean} بنجاح.`);
      setTransferBot(null);
      setTransferTargetId('');
      if (inspectBot?.bot.id === transferBot.id) setInspectBot(null);
      await loadOverview();
      if (prevOwner === currentUser.discordId || clean === currentUser.discordId) {
        await onRefreshOwnBots();
      }
    } catch (err) {
      showErr(err, 'تعذر نقل ملكية البوت.');
    } finally {
      setBusy(false);
    }
  };

  const handleActivateSub = async (e: FormEvent) => {
    e.preventDefault();
    if (!isValidDiscordSnowflake(subTargetId)) {
      setNotice({ type: 'err', text: 'يرجى إدخال Discord ID صحيح (17 إلى 20 رقماً).' });
      return;
    }
    setBusy(true);
    try {
      await adminActivateSubscriptionApi({
        discordId: subTargetId.trim(),
        planId: subPlanId,
        durationDays: subDays,
        maxBots: subMaxBots,
        allowTemplates: subAllowTemplates,
        extend: subExtend,
      });
      showOk(
        `تم تفعيل باقة ${getPlanName(subPlanId)} (${subMaxBots} بوت · ${subAllowTemplates ? 'مع قوالب' : 'بدون قوالب'}) للحساب ${subTargetId.trim()} لمدة ${subDays} يوم.`,
      );
      setSubTargetId('');
      await loadOverview();
    } catch (err) {
      showErr(err, 'تعذر تفعيل الاشتراك.');
    } finally {
      setBusy(false);
    }
  };

  const handleCancelSub = async (discordId: string) => {
    setBusy(true);
    try {
      await adminCancelSubscriptionApi(discordId);
      showOk(`تم إلغاء اشتراك الحساب ${discordId} وإيقاف جميع بوتاته.`);
      await loadOverview();
    } catch (err) {
      showErr(err, 'تعذر إلغاء الاشتراك.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddStaff = async (e: FormEvent) => {
    e.preventDefault();
    if (!isValidDiscordSnowflake(staffIdInput)) {
      setNotice({ type: 'err', text: 'آيدي ديسكورد غير صحيح (17-20 رقماً).' });
      return;
    }
    setBusy(true);
    try {
      await addAdminStaffApi(staffIdInput.trim(), staffNoteInput.trim());
      showOk(`تمت إضافة ${staffIdInput.trim()} إلى فريق الإدارة.`);
      setStaffIdInput('');
      setStaffNoteInput('');
      await loadOverview();
    } catch (err) {
      showErr(err, 'تعذر إضافة عضو الإدارة.');
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveStaff = async (discordId: string) => {
    setBusy(true);
    try {
      await removeAdminStaffApi(discordId);
      showOk(`تمت إزالة ${discordId} من فريق الإدارة.`);
      await loadOverview();
    } catch (err) {
      showErr(err, 'تعذر إزالة عضو الإدارة.');
    } finally {
      setBusy(false);
    }
  };

  const handleBanSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!isValidDiscordSnowflake(banIdInput)) {
      setNotice({ type: 'err', text: 'آيدي ديسكورد غير صحيح (17-20 رقماً).' });
      return;
    }
    setBusy(true);
    try {
      await adminBanUserApi(banIdInput.trim(), banReasonInput.trim());
      showOk(`تم حظر الحساب ${banIdInput.trim()} وإيقاف جميع بوتاته وطرده من الجلسة.`);
      setBanIdInput('');
      setBanReasonInput('');
      await loadOverview();
    } catch (err) {
      showErr(err, 'تعذر حظر الحساب.');
    } finally {
      setBusy(false);
    }
  };

  const handleQuickBan = async (discordId: string, label: string) => {
    setBusy(true);
    try {
      await adminBanUserApi(discordId, `حظر مباشر من لوحة الإدارة (${label})`);
      showOk(`تم حظر ${label} وإيقاف جميع بوتاته.`);
      setDossierUser(null);
      await loadOverview();
    } catch (err) {
      showErr(err, 'تعذر حظر الحساب.');
    } finally {
      setBusy(false);
    }
  };

  const handleUnban = async (discordId: string) => {
    setBusy(true);
    try {
      await adminUnbanUserApi(discordId);
      showOk(`تم فك الحظر عن ${discordId}.`);
      await loadOverview();
    } catch (err) {
      showErr(err, 'تعذر فك الحظر.');
    } finally {
      setBusy(false);
    }
  };

  const handleSavePlan = async (planId: PlanId) => {
    if (!planDrafts) return;
    const draft = planDrafts[planId];
    setSavingPlanId(planId);
    try {
      const monthlySar = Math.max(0, Number(draft.priceMonthlySar ?? getPlanMonthlySar(draft)) || 0);
      const yearlySar = Math.max(0, Number(draft.priceYearlySar ?? getPlanYearlySar(draft)) || 0);
      const res = await updateAdminPlan(planId, {
        nameAr: draft.nameAr,
        audienceAr: draft.audienceAr,
        priceMonthlyUsd: Math.round((monthlySar / 3.75) * 100) / 100,
        priceYearlyUsd: Math.round((yearlySar / 3.75) * 100) / 100,
        priceMonthlySar: monthlySar,
        priceYearlySar: yearlySar,
        maxBots: Number(draft.maxBots),
        backupFrequencyAr: draft.backupFrequencyAr,
        supportLevelAr: draft.supportLevelAr,
      });
      onPlansChanged(res.plans);
      showOk(`تم تحديث باقة "${res.plan.nameAr}" وتطبيق التغييرات على الموقع فوراً.`);
      await loadOverview();
    } catch (err) {
      showErr(err, 'تعذر حفظ تعديلات الباقة.');
    } finally {
      setSavingPlanId(null);
    }
  };

  const handleGenerateCode = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await adminGenerateCodeApi({
        planId: codePlanId,
        durationDays: codeDays,
        maxBots: codeMaxBots,
        allowTemplates: codeAllowTemplates,
        quantity: codeQuantity,
        note: codeNote,
      });
      const generated = (res.codes || [res.code]).map((c) => c.code);
      setLastBatchCodes(generated);
      setCodeNote('');
      showOk(
        generated.length > 1
          ? `تم توليد ${generated.length} كود بنجاح (${codeMaxBots} بوت · ${codeAllowTemplates ? 'مع قوالب جاهزة' : 'بدون قوالب جاهزة'}).`
          : `تم توليد الكود: ${generated[0]}`,
      );
      await loadOverview();
    } catch (err) {
      showErr(err, 'تعذر توليد الكود.');
    } finally {
      setBusy(false);
    }
  };

  const handleReviewRequest = async (requestId: string, decision: 'approved' | 'rejected') => {
    setBusy(true);
    try {
      await adminReviewRequestApi(
        requestId,
        decision,
        decision === 'approved' ? 'تم القبول والتفعيل من لوحة الإدارة' : 'تم رفض الطلب من الإدارة',
      );
      showOk(decision === 'approved' ? 'تم قبول الطلب وتفعيل الاشتراك.' : 'تم رفض الطلب.');
      await loadOverview();
    } catch (err) {
      showErr(err, 'تعذر تحديث الطلب.');
    } finally {
      setBusy(false);
    }
  };

  const tabs: { id: AdminTab; label: string; icon: typeof Shield; count?: number }[] = [
    { id: 'overview', label: 'نظرة عامة', icon: Shield },
    { id: 'bots', label: 'كل البوتات والعملاء', icon: Server, count: data?.stats.totalBots },
    { id: 'clients', label: 'العملاء والاشتراكات', icon: Users, count: data?.stats.totalUsers },
    { id: 'plans', label: 'الباقات والأسعار', icon: PackageCheck },
    { id: 'staff', label: 'إدارة الفريق', icon: UserPlus, count: data?.stats.staffCount },
    { id: 'bans', label: 'الحظر', icon: Ban, count: data?.stats.bannedUsers },
    { id: 'requests', label: 'الطلبات والأكواد', icon: KeyRound, count: data?.stats.pendingRequests },
    { id: 'reports', label: 'التقارير والتذاكر والسجلات', icon: BarChart3 },
  ];

  const filteredBots = (data?.bots || []).filter((b) => {
    if (botOnlineOnly && b.status !== 'online') return false;
    const q = botSearch.trim().toLowerCase();
    if (!q) return true;
    const guildNames = (guildsByBotId[b.id]?.guilds || []).map((g) => g.name.toLowerCase()).join(' ');
    return (
      b.name.toLowerCase().includes(q) ||
      b.ownerId.includes(q) ||
      (b.owner?.username || '').toLowerCase().includes(q) ||
      (b.owner?.globalName || '').toLowerCase().includes(q) ||
      guildNames.includes(q)
    );
  });

  const filteredClients = (data?.users || []).filter((u) => {
    const q = clientSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      u.profile.discordId.includes(q) ||
      u.profile.username.toLowerCase().includes(q) ||
      u.profile.globalName.toLowerCase().includes(q) ||
      u.profile.email.toLowerCase().includes(q)
    );
  });

  const openDossierById = (discordId: string) => {
    const found = data?.users.find((u) => u.profile.discordId === discordId);
    if (found) setDossierUser(found);
  };

  if (loading) {
    return (
      <div className="py-16 text-center text-sm text-slate-400">
        جاري تحميل بيانات لوحة الإدارة...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white tracking-tight">لوحة تحكم الإدارة الكاملة</h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-1">
            {isOwner
              ? 'صلاحية المالك الأساسي الكاملة · إدارة الفريق والاشتراكات والباقات وجميع البوتات والعملاء'
              : 'صلاحية عضو إدارة · إدارة الاشتراكات والحظر والباقات ومراقبة كل البوتات والعملاء'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            void loadOverview();
            void loadGuilds(true);
          }}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#11161F] border border-[#1F2735] hover:bg-[#171E2B] text-xs text-slate-200 cursor-pointer"
        >
          <RotateCw className="w-3.5 h-3.5" />
          <span>تحديث البيانات</span>
        </button>
      </div>

      {/* Feedback Banner */}
      {notice && (
        <div
          role="alert"
          className={`px-4 py-3 rounded-lg text-xs border flex items-center justify-between gap-3 ${
            notice.type === 'ok'
              ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
              : 'bg-red-500/10 border-red-500/25 text-red-300'
          }`}
        >
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Horizontal Tab Bar */}
      <div className="border-b border-[#1D2433] overflow-x-auto">
        <div className="flex items-center gap-1 min-w-max">
          {tabs.map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`relative inline-flex items-center gap-2 px-4 py-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active ? 'text-blue-400' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
                {typeof t.count === 'number' && (
                  <span className="font-mono text-[11px] text-slate-500 tabular-nums">{t.count}</span>
                )}
                {active && (
                  <span className="absolute inset-x-2 bottom-0 h-[2px] bg-blue-500 rounded-t" />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* ================= TAB: OVERVIEW ================= */}
      {tab === 'overview' && data && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 md:grid-cols-4 border border-[#1E2534] rounded-xl bg-[#11151E] overflow-hidden">
            {[
              { label: 'إجمالي العملاء', value: data.stats.totalUsers, color: 'text-white' },
              { label: 'اشتراكات نشطة', value: data.stats.activeSubs, color: 'text-emerald-400' },
              { label: 'كل البوتات المسجلة', value: data.stats.totalBots, color: 'text-blue-400' },
              { label: 'بوتات تعمل الآن', value: data.stats.onlineBots, color: 'text-emerald-400' },
              { label: 'أعضاء الإدارة', value: data.stats.staffCount, color: 'text-white' },
              { label: 'الحسابات المحظورة', value: data.stats.bannedUsers, color: 'text-red-400' },
              { label: 'طلبات بانتظار المراجعة', value: data.stats.pendingRequests, color: 'text-amber-400' },
              { label: 'أكواد غير مستخدمة', value: data.stats.unusedCodes, color: 'text-slate-200' },
            ].map((stat, idx) => (
              <div
                key={stat.label}
                className={`p-5 border-[#1E2534] ${idx < 4 ? 'border-b' : ''} ${idx % 4 !== 3 ? 'md:border-l' : ''} ${idx % 2 === 0 ? 'border-l' : ''}`}
              >
                <p className="text-xs text-slate-400 mb-1.5">{stat.label}</p>
                <p className={`text-2xl font-bold font-mono tabular-nums ${stat.color}`}>
                  {stat.value}
                </p>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <section className="bg-[#11151E] border border-[#1E2534] rounded-xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[#1E2534] flex items-center justify-between">
                <h2 className="text-sm font-semibold text-white">أحدث العملاء المسجلين</h2>
                <button
                  type="button"
                  onClick={() => setTab('clients')}
                  className="text-xs text-blue-400 hover:text-blue-300 cursor-pointer"
                >
                  عرض الكل
                </button>
              </div>
              <div className="divide-y divide-[#1E2534]">
                {data.users.slice(0, 5).map((u) => (
                  <button
                    key={u.profile.discordId}
                    type="button"
                    onClick={() => setDossierUser(u)}
                    className="w-full px-5 py-3 flex items-center justify-between gap-3 hover:bg-[#171D2A] text-right cursor-pointer"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <img
                        src={u.profile.avatarUrl}
                        alt={u.profile.globalName}
                        className="w-9 h-9 rounded-full border border-[#283246] object-cover shrink-0"
                        referrerPolicy="no-referrer"
                      />
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-white truncate">{u.profile.globalName}</p>
                        <p className="text-xs text-slate-400 font-mono truncate" dir="ltr">
                          @{u.profile.username} · {u.profile.discordId}
                        </p>
                      </div>
                    </div>
                    <span className="text-xs font-mono text-slate-400 shrink-0">{u.botCount} بوت</span>
                  </button>
                ))}
              </div>
            </section>

            <section className="bg-[#11151E] border border-[#1E2534] rounded-xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[#1E2534] flex items-center justify-between">
                <h2 className="text-sm font-semibold text-white">أحدث البوتات المسجلة</h2>
                <button
                  type="button"
                  onClick={() => setTab('bots')}
                  className="text-xs text-blue-400 hover:text-blue-300 cursor-pointer"
                >
                  التحكم الكامل
                </button>
              </div>
              <div className="divide-y divide-[#1E2534]">
                {data.bots.length === 0 ? (
                  <p className="py-10 text-center text-xs text-slate-500">لا توجد بوتات مسجلة بعد.</p>
                ) : (
                  data.bots.slice(0, 5).map((b) => (
                    <div key={b.id} className="px-5 py-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-white truncate">{b.name}</p>
                        <p className="text-xs text-slate-400 truncate">
                          المالك: {b.owner?.globalName || b.ownerId}
                        </p>
                      </div>
                      <span
                        className={`text-xs shrink-0 ${b.status === 'online' ? 'text-emerald-400' : 'text-slate-400'}`}
                      >
                        {b.status === 'online' ? 'يعمل' : 'متوقف'}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>
        </div>
      )}

      {/* ================= TAB: REPORTS, TICKETS, AUDIT & DB BACKUPS ================= */}
      {tab === 'reports' && <AdminExtrasPanel liveSyncTick={liveSyncTick + liveTicketsTick} />}

      {/* ================= TAB: ALL BOTS ACROSS ALL CLIENTS ================= */}
      {tab === 'bots' && data && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5 flex-1">
              <div className="relative flex-1 min-w-[220px] max-w-sm">
                <Search className="w-4 h-4 text-slate-500 absolute right-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={botSearch}
                  onChange={(e) => setBotSearch(e.target.value)}
                  placeholder="ابحث باسم البوت أو السيرفر أو العميل أو ID..."
                  className="w-full pr-10 pl-3 py-2.5 rounded-lg bg-[#11151E] border border-[#1E2534] text-xs text-white focus:outline-none focus:border-blue-500"
                />
              </div>
              <div className="flex items-center gap-1 p-1 bg-[#11151E] border border-[#1E2534] rounded-lg">
                <button
                  type="button"
                  onClick={() => setBotOnlineOnly(false)}
                  className={`px-3 py-1 rounded text-xs cursor-pointer ${
                    !botOnlineOnly ? 'bg-[#1F2739] text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  كل البوتات ({data.bots.length})
                </button>
                <button
                  type="button"
                  onClick={() => setBotOnlineOnly(true)}
                  className={`px-3 py-1 rounded text-xs cursor-pointer ${
                    botOnlineOnly ? 'bg-emerald-600/25 text-emerald-300' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  الشغالة الآن ({data.stats.onlineBots})
                </button>
              </div>
            </div>
            <button
              type="button"
              disabled={loadingGuilds}
              onClick={() => void loadGuilds(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#11151E] border border-[#283246] hover:bg-[#1A2232] text-xs text-slate-200 cursor-pointer"
            >
              <RotateCw className={`w-3.5 h-3.5 ${loadingGuilds ? 'animate-spin' : ''}`} />
              <span>{loadingGuilds ? 'جاري جلب السيرفرات...' : 'تحديث سيرفرات البوتات'}</span>
            </button>
          </div>

          <div className="bg-[#11151E] border border-[#1E2534] rounded-xl overflow-x-auto">
            <table className="w-full text-sm min-w-[960px]">
              <thead className="border-b border-[#1E2534] text-xs text-slate-400 bg-[#0D1119]">
                <tr>
                  <th className="text-right font-medium px-5 py-3.5">البوت</th>
                  <th className="text-right font-medium px-4 py-3.5">العميل (صورة + بيانات ديسكورد)</th>
                  <th className="text-right font-medium px-4 py-3.5">السيرفرات الداخلة (الصورة + الرابط)</th>
                  <th className="text-right font-medium px-4 py-3.5">الحالة</th>
                  <th className="text-left font-medium px-5 py-3.5">التحكم الإداري</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2534]">
                {filteredBots.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-12 text-center text-xs text-slate-500">
                      لا توجد بوتات مسجلة مطابقة للبحث.
                    </td>
                  </tr>
                ) : (
                  filteredBots.map((bot) => {
                    const gInfo = guildsByBotId[bot.id];
                    return (
                    <tr key={bot.id} className="hover:bg-[#161C29]/60 align-top">
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-2.5">
                          {gInfo?.botAvatarUrl && (
                            <img
                              src={gInfo.botAvatarUrl}
                              alt={bot.name}
                              className="w-8 h-8 rounded-full border border-[#283246] object-cover shrink-0"
                              referrerPolicy="no-referrer"
                            />
                          )}
                          <div className="min-w-0">
                            <p className="font-semibold text-white">{bot.name}</p>
                            <p className="text-[11px] font-mono text-slate-400" dir="ltr">
                              {RUNTIME_LABELS[bot.runtime]} · {bot.fileCount} files
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        <button
                          type="button"
                          onClick={() => openDossierById(bot.ownerId)}
                          className="flex items-center gap-2.5 text-right group cursor-pointer"
                        >
                          <img
                            src={bot.owner?.avatarUrl || `https://cdn.discordapp.com/embed/avatars/0.png`}
                            alt={bot.owner?.globalName || bot.ownerId}
                            className="w-8 h-8 rounded-full border border-[#283246] object-cover shrink-0"
                            referrerPolicy="no-referrer"
                          />
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-white group-hover:text-blue-400 truncate">
                              {bot.owner?.globalName || `مستخدم (${bot.ownerId})`}
                              {bot.ownerBanned && <span className="text-red-400 mr-1.5">· محظور</span>}
                            </p>
                            <p className="text-[11px] font-mono text-slate-400 truncate" dir="ltr">
                              @{bot.owner?.username || '—'} · {bot.ownerId}
                            </p>
                          </div>
                        </button>
                      </td>
                      <td className="px-4 py-3.5 max-w-[300px]">
                        {!gInfo ? (
                          <span className="text-[11px] text-slate-500">جاري الفحص...</span>
                        ) : gInfo.status === 'no_token' ? (
                          <span className="text-[11px] text-amber-400">بدون توكن (.env فارغ)</span>
                        ) : gInfo.status === 'error' ? (
                          <span className="text-[11px] text-red-400">{gInfo.message || 'تعذر جلب السيرفرات'}</span>
                        ) : gInfo.guilds.length === 0 ? (
                          <span className="text-[11px] text-slate-400">غير داخل أي سيرفر بعد</span>
                        ) : (
                          <div className="space-y-1.5">
                            <div className="flex flex-wrap gap-1.5">
                              {gInfo.guilds.slice(0, 4).map((g) => (
                                <a
                                  key={g.id}
                                  href={g.inviteUrl || g.channelUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  title={`${g.name} — ${g.inviteUrl ? 'رابط دعوة مباشر' : 'فتح السيرفر في ديسكورد'}`}
                                  className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-[#0A0E16] hover:bg-[#161F30] border border-[#243045] text-[11px] text-slate-200 max-w-[210px]"
                                >
                                  {g.iconUrl ? (
                                    <img
                                      src={g.iconUrl}
                                      alt={g.name}
                                      className="w-5 h-5 rounded-full object-cover shrink-0"
                                      referrerPolicy="no-referrer"
                                    />
                                  ) : (
                                    <span className="w-5 h-5 rounded-full bg-blue-600/25 text-blue-300 text-[10px] font-bold flex items-center justify-center shrink-0">
                                      {g.name.slice(0, 1)}
                                    </span>
                                  )}
                                  <span className="truncate">{g.name}</span>
                                  <ExternalLink className="w-3 h-3 text-slate-400 shrink-0" />
                                </a>
                              ))}
                            </div>
                            {gInfo.guildCount > 4 && (
                              <button
                                type="button"
                                onClick={() => handleInspectBot(bot.id)}
                                className="text-[11px] text-blue-400 hover:underline cursor-pointer"
                              >
                                عرض كل السيرفرات ({gInfo.guildCount})
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-xs">
                        <span className={bot.status === 'online' ? 'text-emerald-400' : bot.status === 'error' ? 'text-red-400' : 'text-slate-400'}>
                          {bot.status === 'online' ? 'يعمل الآن' : bot.status === 'error' ? 'خطأ' : 'متوقف'}
                        </span>
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            disabled={busy}
                            title="تشغيل البوت"
                            onClick={() => handleBotPower(bot, 'start')}
                            className="p-2 rounded-lg border border-emerald-500/35 text-emerald-400 hover:bg-emerald-500/15 cursor-pointer"
                          >
                            <Play className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            title="إعادة تشغيل"
                            onClick={() => handleBotPower(bot, 'restart')}
                            className="p-2 rounded-lg border border-[#283246] text-slate-200 hover:bg-[#1C2434] cursor-pointer"
                          >
                            <RotateCw className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            title="إيقاف البوت"
                            onClick={() => handleBotPower(bot, 'stop')}
                            className="p-2 rounded-lg border border-amber-500/35 text-amber-300 hover:bg-amber-500/15 cursor-pointer"
                          >
                            <Square className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            title="نقل ملكية البوت"
                            onClick={() => {
                              setTransferBot(bot);
                              setTransferTargetId('');
                            }}
                            className="p-2 rounded-lg border border-amber-500/35 text-amber-300 hover:bg-amber-500/15 cursor-pointer"
                          >
                            <ArrowLeftRight className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            title="فحص ملفات وسجلات البوت"
                            onClick={() => handleInspectBot(bot.id)}
                            className="p-2 rounded-lg border border-blue-500/35 text-blue-400 hover:bg-blue-500/15 cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            title="حذف البوت نهائياً"
                            onClick={() => handleDeleteBot(bot)}
                            className="p-2 rounded-lg border border-red-500/35 text-red-400 hover:bg-red-500/15 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ================= TAB: CLIENTS & SUBSCRIPTIONS ================= */}
      {tab === 'clients' && data && (
        <div className="space-y-6">
          {/* Manual activate / extend form */}
          <form
            onSubmit={handleActivateSub}
            className="bg-[#11151E] border border-[#1E2534] rounded-xl p-5 space-y-3"
          >
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
              <div className="md:col-span-4">
                <label className="block text-xs text-slate-400 mb-1.5">Discord ID لتفعيل / تمديد الاشتراك</label>
                <input
                  type="text"
                  dir="ltr"
                  value={subTargetId}
                  onChange={(e) => setSubTargetId(e.target.value.replace(/[^\d]/g, ''))}
                  placeholder="985585138463289344"
                  className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs font-mono text-white"
                />
              </div>
              <div className="md:col-span-3">
                <label className="block text-xs text-slate-400 mb-1.5">الباقة</label>
                <select
                  value={subPlanId}
                  onChange={(e) => {
                    const nextId = e.target.value as PlanId;
                    setSubPlanId(nextId);
                    const matched = data.plans.find((p) => p.id === nextId);
                    if (matched) setSubMaxBots(matched.maxBots);
                  }}
                  className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs text-white"
                >
                  {data.plans.map((p) => (
                    <option key={p.id} value={p.id}>{p.nameAr}</option>
                  ))}
                </select>
              </div>
              <div className="md:col-span-2">
                <label className="block text-xs text-slate-400 mb-1.5">عدد البوتات</label>
                <input
                  type="number"
                  min={1}
                  max={500}
                  value={subMaxBots}
                  onChange={(e) => setSubMaxBots(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs font-mono text-white"
                />
              </div>
              <div className="md:col-span-3">
                <label className="block text-xs text-slate-400 mb-1.5">المدة (يوم)</label>
                <input
                  type="number"
                  min={1}
                  max={3650}
                  value={subDays}
                  onChange={(e) => setSubDays(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs font-mono text-white"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-4 text-xs text-slate-300">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={subAllowTemplates}
                    onChange={(e) => setSubAllowTemplates(e.target.checked)}
                    className="accent-blue-600"
                  />
                  <span>السماح بمتجر القوالب الجاهزة</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={subExtend}
                    onChange={(e) => setSubExtend(e.target.checked)}
                    className="accent-blue-600"
                  />
                  <span>تمديد المدة الحالية</span>
                </label>
              </div>
              <button
                type="submit"
                disabled={busy}
                className="py-2 px-5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer"
              >
                تفعيل الاشتراك
              </button>
            </div>
          </form>

          <div className="relative max-w-sm">
            <Search className="w-4 h-4 text-slate-500 absolute right-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={clientSearch}
              onChange={(e) => setClientSearch(e.target.value)}
              placeholder="ابحث بالاسم أو اليوزر أو الإيميل أو Discord ID..."
              className="w-full pr-10 pl-3 py-2.5 rounded-lg bg-[#11151E] border border-[#1E2534] text-xs text-white focus:outline-none focus:border-blue-500"
            />
          </div>

          <div className="bg-[#11151E] border border-[#1E2534] rounded-xl overflow-x-auto">
            <table className="w-full text-sm min-w-[820px]">
              <thead className="border-b border-[#1E2534] text-xs text-slate-400 bg-[#0D1119]">
                <tr>
                  <th className="text-right font-medium px-5 py-3.5">العميل (ديسكورد)</th>
                  <th className="text-right font-medium px-4 py-3.5">الاشتراك</th>
                  <th className="text-right font-medium px-4 py-3.5">البوتات</th>
                  <th className="text-right font-medium px-4 py-3.5">الحالة</th>
                  <th className="text-left font-medium px-5 py-3.5">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2534]">
                {filteredClients.map((u) => {
                  const sub = u.subscription;
                  const days = getRemainingDays(sub);
                  return (
                    <tr key={u.profile.discordId} className="hover:bg-[#161C29]/60">
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-3">
                          <img
                            src={u.profile.avatarUrl}
                            alt={u.profile.globalName}
                            className="w-10 h-10 rounded-full border border-[#283246] object-cover shrink-0"
                            referrerPolicy="no-referrer"
                          />
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-white truncate">
                              {u.profile.globalName}
                              {u.isOwner && <span className="text-xs text-blue-400 mr-2">المالك</span>}
                              {!u.isOwner && u.isAdmin && <span className="text-xs text-emerald-400 mr-2">إدارة</span>}
                            </p>
                            <p className="text-[11px] font-mono text-slate-400 truncate" dir="ltr">
                              @{u.profile.username} · {u.profile.discordId}
                            </p>
                            {u.profile.email && (
                              <p className="text-[11px] text-slate-500 truncate" dir="ltr">
                                {u.profile.email}
                              </p>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3.5 text-xs">
                        {sub ? (
                          <div>
                            <p className="text-white font-medium">{getPlanName(sub.planId)}</p>
                            <p className={sub.status === 'active' && days > 0 ? 'text-emerald-400' : 'text-red-400'}>
                              {sub.status === 'suspended' ? 'ملغي / موقوف' : days > 0 ? `نشط · متبقي ${days}ي` : 'منتهي'}
                            </p>
                          </div>
                        ) : (
                          <span className="text-slate-500">لا يوجد اشتراك</span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-xs font-mono text-slate-200">
                        {u.botCount} ({u.onlineBotCount} يعمل)
                      </td>
                      <td className="px-4 py-3.5 text-xs">
                        {u.isBanned ? (
                          <span className="text-red-400 font-medium">محظور</span>
                        ) : (
                          <span className="text-emerald-400">سليم</span>
                        )}
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center justify-end gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => setDossierUser(u)}
                            className="px-2.5 py-1.5 rounded-lg border border-[#283246] text-xs text-slate-200 hover:bg-[#1C2434] cursor-pointer"
                          >
                            ملف ديسكورد
                          </button>
                          <button
                            type="button"
                            onClick={() => setSubTargetId(u.profile.discordId)}
                            className="px-2.5 py-1.5 rounded-lg border border-blue-500/35 text-xs text-blue-400 hover:bg-blue-500/15 cursor-pointer"
                          >
                            اشتراك
                          </button>
                          {sub && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={async () => {
                                setBusy(true);
                                try {
                                  const res = await adminRequestPaymentDmApi(u.profile.discordId);
                                  if (res.dmSent) {
                                    showOk(`تم إرسال طلب السداد ورابط الدفع (${res.invoice.orderNumber}) للعميل في خاص ديسكورد.`);
                                  } else {
                                    showErr(
                                      new Error(
                                        `تم إنشاء الفاتورة ${res.invoice.orderNumber}${res.checkoutUrl ? ' ورابط الدفع' : ''} لكن تعذر إرسال الخاص (${res.dmReason || 'تأكد من DISCORD_BOT_TOKEN وأن الخاص مفتوح'}).`,
                                      ),
                                      'تعذر إرسال رسالة ديسكورد.',
                                    );
                                  }
                                  await loadInvoices();
                                } catch (err) {
                                  showErr(err, 'تعذر إنشاء طلب السداد.');
                                } finally {
                                  setBusy(false);
                                }
                              }}
                              className="px-2.5 py-1.5 rounded-lg border border-emerald-500/35 text-xs text-emerald-400 hover:bg-emerald-500/15 cursor-pointer disabled:opacity-50"
                            >
                              طلب سداد بالخاص
                            </button>
                          )}
                          {sub && sub.status === 'active' && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleCancelSub(u.profile.discordId)}
                              className="px-2.5 py-1.5 rounded-lg border border-amber-500/35 text-xs text-amber-300 hover:bg-amber-500/15 cursor-pointer"
                            >
                              إلغاء الاشتراك
                            </button>
                          )}
                          {!u.isOwner && !u.isBanned && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleQuickBan(u.profile.discordId, u.profile.globalName)}
                              className="px-2.5 py-1.5 rounded-lg border border-red-500/35 text-xs text-red-400 hover:bg-red-500/15 cursor-pointer"
                            >
                              حظر
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ================= TAB: EDITABLE PLANS & PRICING ================= */}
      {tab === 'plans' && planDrafts && (
        <div className="space-y-4">
          <p className="text-xs text-slate-400">
            عدّل اسم كل باقة ووصفها وأسعارها وعدد البوتات والنسخ الاحتياطي، وستظهر التعديلات فوراً في الصفحة الرئيسية وبوابة الاشتراك.
          </p>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            {(['starter', 'pro', 'enterprise'] as PlanId[]).map((planId) => {
              const draft = planDrafts[planId];
              const updateField = <K extends keyof PlanSpec>(key: K, val: PlanSpec[K]) => {
                setPlanDrafts((prev) =>
                  prev ? { ...prev, [planId]: { ...prev[planId], [key]: val } } : prev,
                );
              };
              return (
                <div
                  key={planId}
                  className={`bg-[#11151E] border rounded-xl p-5 space-y-3.5 ${
                    planId === 'pro' ? 'border-blue-500/50' : 'border-[#1E2534]'
                  }`}
                >
                  <div className="flex items-center justify-between border-b border-[#1E2534] pb-2.5">
                    <span className="text-xs font-mono text-slate-500 uppercase">{planId}</span>
                    {planId === 'pro' && <span className="text-xs text-blue-400">الأكثر اختياراً</span>}
                  </div>
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">اسم الباقة</label>
                    <input
                      type="text"
                      value={draft.nameAr}
                      onChange={(e) => updateField('nameAr', e.target.value)}
                      className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-sm text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">وصف الباقة</label>
                    <input
                      type="text"
                      value={draft.audienceAr}
                      onChange={(e) => updateField('audienceAr', e.target.value)}
                      className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs text-white"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-slate-400 mb-1">السعر الشهري (ر.س)</label>
                      <input
                        type="number"
                        min={0}
                        step="0.5"
                        value={draft.priceMonthlySar ?? getPlanMonthlySar(draft)}
                        onChange={(e) => updateField('priceMonthlySar', Number(e.target.value))}
                        className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs font-mono text-white"
                        dir="ltr"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-400 mb-1">السعر السنوي (ر.س)</label>
                      <input
                        type="number"
                        min={0}
                        step="1"
                        value={draft.priceYearlySar ?? getPlanYearlySar(draft)}
                        onChange={(e) => updateField('priceYearlySar', Number(e.target.value))}
                        className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs font-mono text-white"
                        dir="ltr"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-slate-400 mb-1">عدد البوتات</label>
                      <input
                        type="number"
                        min={1}
                        max={500}
                        value={draft.maxBots}
                        onChange={(e) => updateField('maxBots', Number(e.target.value))}
                        className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs font-mono text-white"
                        dir="ltr"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-400 mb-1">النسخ الاحتياطي</label>
                      <input
                        type="text"
                        value={draft.backupFrequencyAr}
                        onChange={(e) => updateField('backupFrequencyAr', e.target.value)}
                        className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs text-white"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">مستوى الدعم الفني</label>
                    <input
                      type="text"
                      value={draft.supportLevelAr}
                      onChange={(e) => updateField('supportLevelAr', e.target.value)}
                      className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs text-white"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={savingPlanId === planId}
                    onClick={() => handleSavePlan(planId)}
                    className="w-full py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                  >
                    {savingPlanId === planId ? 'جاري الحفظ...' : 'حفظ تعديلات الباقة'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ================= TAB: STAFF MANAGEMENT (OWNER ONLY EDIT) ================= */}
      {tab === 'staff' && data && (
        <div className="space-y-5">
          {isOwner ? (
            <form
              onSubmit={handleAddStaff}
              className="bg-[#11151E] border border-[#1E2534] rounded-xl p-5 grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
            >
              <div className="md:col-span-5">
                <label className="block text-xs text-slate-400 mb-1.5">Discord ID لعضو الإدارة الجديد</label>
                <input
                  type="text"
                  dir="ltr"
                  value={staffIdInput}
                  onChange={(e) => setStaffIdInput(e.target.value.replace(/[^\d]/g, ''))}
                  placeholder="123456789012345678"
                  className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs font-mono text-white"
                />
              </div>
              <div className="md:col-span-4">
                <label className="block text-xs text-slate-400 mb-1.5">المسمى / ملاحظة</label>
                <input
                  type="text"
                  value={staffNoteInput}
                  onChange={(e) => setStaffNoteInput(e.target.value)}
                  placeholder="مشرف مبيعات ودعم"
                  className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs text-white"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="md:col-span-3 py-2 px-4 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <UserPlus className="w-4 h-4" />
                <span>إضافة إلى الإدارة</span>
              </button>
            </form>
          ) : (
            <div className="p-4 rounded-xl bg-[#11151E] border border-[#1E2534] text-xs text-slate-400">
              إضافة أو إزالة أعضاء الإدارة متاحة فقط لمالك المنصة الأساسي (<span className="font-mono text-slate-200">{OWNER_DISCORD_ID}</span>).
            </div>
          )}

          <div className="bg-[#11151E] border border-[#1E2534] rounded-xl divide-y divide-[#1E2534]">
            <div className="px-5 py-3.5 flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-white">المالك الأساسي للمنصة</p>
                <p className="text-xs font-mono text-blue-400" dir="ltr">{OWNER_DISCORD_ID}</p>
              </div>
              <span className="text-xs text-blue-400">لا يمكن إزالته</span>
            </div>

            {data.staff.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-500">لم تتم إضافة أعضاء إدارة إضافيين بعد.</p>
            ) : (
              data.staff.map((s) => (
                <div key={s.discordId} className="px-5 py-3.5 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <img
                      src={s.avatarUrl || `https://cdn.discordapp.com/embed/avatars/0.png`}
                      alt={s.globalName || s.discordId}
                      className="w-9 h-9 rounded-full border border-[#283246] object-cover"
                      referrerPolicy="no-referrer"
                    />
                    <div>
                      <p className="text-sm font-medium text-white">
                        {s.globalName || s.username || 'عضو إدارة'}
                      </p>
                      <p className="text-xs text-slate-400">
                        <span className="font-mono" dir="ltr">{s.discordId}</span> · {s.note}
                      </p>
                    </div>
                  </div>
                  {isOwner && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleRemoveStaff(s.discordId)}
                      className="px-3 py-1.5 rounded-lg border border-red-500/35 text-xs text-red-400 hover:bg-red-500/15 cursor-pointer"
                    >
                      إزالة
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* ================= TAB: BANS ================= */}
      {tab === 'bans' && data && (
        <div className="space-y-5">
          <form
            onSubmit={handleBanSubmit}
            className="bg-[#11151E] border border-[#1E2534] rounded-xl p-5 grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
          >
            <div className="md:col-span-4">
              <label className="block text-xs text-slate-400 mb-1.5">Discord ID للحظر</label>
              <input
                type="text"
                dir="ltr"
                value={banIdInput}
                onChange={(e) => setBanIdInput(e.target.value.replace(/[^\d]/g, ''))}
                placeholder="123456789012345678"
                className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs font-mono text-white"
              />
            </div>
            <div className="md:col-span-5">
              <label className="block text-xs text-slate-400 mb-1.5">سبب الحظر</label>
              <input
                type="text"
                value={banReasonInput}
                onChange={(e) => setBanReasonInput(e.target.value)}
                placeholder="مخالفة شروط الاستخدام أو انتهاء التعاقد..."
                className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs text-white"
              />
            </div>
            <div className="md:col-span-12 text-[11px] text-slate-400">
              عند الحظر يتم إيقاف جميع بوتات المستخدم، وحظر حسابه + <strong className="text-slate-200">جهازه وعنوان الشبكة (IP)</strong> من فتح الموقع حتى تفك الحظر.
            </div>
            <button
              type="submit"
              disabled={busy}
              className="md:col-span-3 py-2 px-4 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Ban className="w-4 h-4" />
              <span>حظر الحساب والجهاز</span>
            </button>
          </form>

          <div className="bg-[#11151E] border border-[#1E2534] rounded-xl divide-y divide-[#1E2534]">
            {data.bans.length === 0 ? (
              <p className="py-10 text-center text-xs text-slate-500">لا توجد حسابات محظورة حالياً.</p>
            ) : (
              data.bans.map((b) => (
                <div key={b.discordId} className="px-5 py-3.5 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <img
                      src={b.avatarUrl || `https://cdn.discordapp.com/embed/avatars/0.png`}
                      alt={b.globalName || b.discordId}
                      className="w-9 h-9 rounded-full border border-red-500/30 object-cover"
                      referrerPolicy="no-referrer"
                    />
                    <div>
                      <p className="text-sm font-medium text-white">
                        {b.globalName || b.username || b.discordId}
                      </p>
                      <p className="text-xs text-red-300">
                        {b.reason} · <span className="font-mono text-slate-400" dir="ltr">{b.discordId}</span>
                      </p>
                      {(Number(b.bannedDeviceCount || 0) > 0 || Number(b.bannedIpCount || 0) > 0) && (
                        <p className="text-[11px] text-amber-300/90 mt-0.5">
                          حظر جهاز وشبكة فعّال ({b.bannedDeviceCount || 0} جهاز · {b.bannedIpCount || 0} شبكة)
                        </p>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleUnban(b.discordId)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-500/35 text-xs text-emerald-400 hover:bg-emerald-500/15 cursor-pointer"
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    <span>فك الحظر</span>
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* ================= TAB: REQUESTS & ACTIVATION CODES ================= */}
      {tab === 'requests' && data && (
        <div className="space-y-6">
          <section className="bg-[#11151E] border border-[#1E2534] rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#1E2534]">
              <h2 className="text-sm font-semibold text-white">طلبات الاشتراك ({data.requests.length})</h2>
            </div>
            <div className="divide-y divide-[#1E2534]">
              {data.requests.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-500">لا توجد طلبات اشتراك حالياً.</p>
              ) : (
                data.requests.map((r) => {
                  const owner = data.users.find((u) => u.profile.discordId === r.userId);
                  return (
                    <div key={r.id} className="px-5 py-4 flex flex-wrap items-center justify-between gap-4">
                      <div className="flex items-center gap-3 min-w-0">
                        <img
                          src={owner?.profile.avatarUrl || `https://cdn.discordapp.com/embed/avatars/0.png`}
                          alt={r.displayName}
                          className="w-9 h-9 rounded-full border border-[#283246] object-cover shrink-0"
                          referrerPolicy="no-referrer"
                        />
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-white">
                            {r.displayName} · <span className="text-blue-400">{getPlanName(r.planId)}</span>
                          </p>
                          <p className="text-xs text-slate-400 font-mono" dir="ltr">
                            {r.discordUsername}
                          </p>
                          {r.note && <p className="text-xs text-slate-300 mt-1">{r.note}</p>}
                        </div>
                      </div>

                      {r.status === 'pending' ? (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleReviewRequest(r.id, 'approved')}
                            className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium cursor-pointer"
                          >
                            قبول وتفعيل
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleReviewRequest(r.id, 'rejected')}
                            className="px-3.5 py-1.5 rounded-lg border border-red-500/35 text-red-400 hover:bg-red-500/15 text-xs cursor-pointer"
                          >
                            رفض
                          </button>
                        </div>
                      ) : (
                        <span className={`text-xs font-medium ${r.status === 'approved' ? 'text-emerald-400' : 'text-red-400'}`}>
                          {r.status === 'approved' ? 'مقبول ومفعّل' : 'مرفوض'}
                        </span>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </section>

          <section className="bg-[#11151E] border border-[#1E2534] rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#1E2534] flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">الفواتير وطلبات الدفع الإلكتروني ({adminInvoices.length})</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs min-w-[640px]">
                <thead className="border-b border-[#1E2534] text-slate-400">
                  <tr>
                    <th className="text-right font-medium px-5 py-3">رقم الطلب</th>
                    <th className="text-right font-medium px-4 py-3">العميل</th>
                    <th className="text-right font-medium px-4 py-3">الباقة</th>
                    <th className="text-right font-medium px-4 py-3">المبلغ</th>
                    <th className="text-right font-medium px-4 py-3">الحالة</th>
                    <th className="text-right font-medium px-5 py-3">إجراء</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E2534]">
                  {adminInvoices.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-500">لا توجد فواتير بعد.</td>
                    </tr>
                  ) : (
                    adminInvoices.map((inv) => {
                      const sym = inv.currency === 'SAR' ? 'ر.س' : '$';
                      return (
                        <tr key={inv.id}>
                          <td className="px-5 py-3 font-mono text-slate-200" dir="ltr">{inv.orderNumber}</td>
                          <td className="px-4 py-3 text-white">{inv.userDisplayName || inv.userUsername}</td>
                          <td className="px-4 py-3 text-slate-300">{getPlanName(inv.planId)}</td>
                          <td className="px-4 py-3 font-mono text-slate-200" dir="ltr">{inv.displayAmount.toFixed(2)} {sym}</td>
                          <td className="px-4 py-3">
                            <span className={inv.status === 'paid' ? 'text-emerald-400 font-medium' : inv.status === 'failed' ? 'text-red-400' : 'text-amber-400'}>
                              {inv.status === 'paid' ? 'مدفوعة ومفعّلة' : inv.status === 'failed' ? 'فشل' : 'بانتظار السداد'}
                            </span>
                          </td>
                          <td className="px-5 py-3">
                            <div className="flex flex-wrap items-center gap-2">
                              <a
                                href={inv.invoiceUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-blue-400 hover:text-blue-300 inline-flex items-center gap-1"
                              >
                                <ExternalLink className="w-3 h-3" />
                                <span>الفاتورة</span>
                              </a>
                              {inv.status === 'pending' && inv.checkoutUrl && (
                                <a
                                  href={inv.checkoutUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-sky-400 hover:text-sky-300 inline-flex items-center gap-1"
                                >
                                  <ExternalLink className="w-3 h-3" />
                                  <span>رابط الدفع</span>
                                </a>
                              )}
                              {inv.status === 'pending' && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={async () => {
                                    setBusy(true);
                                    try {
                                      const res = await adminSendInvoiceReminderApi(inv.id);
                                      if (res.dmSent) {
                                        showOk(`تم إرسال طلب السداد للطلب ${inv.orderNumber} في خاص ديسكورد.`);
                                      } else {
                                        showErr(
                                          new Error(`تعذر إرسال الخاص (${res.dmReason || 'تأكد من DISCORD_BOT_TOKEN وأن الخاص مفتوح'}).`),
                                          'تعذر إرسال رسالة ديسكورد.',
                                        );
                                      }
                                      await loadInvoices();
                                    } catch (err) {
                                      showErr(err, 'تعذر إرسال طلب السداد.');
                                    } finally {
                                      setBusy(false);
                                    }
                                  }}
                                  className="px-2.5 py-1 rounded border border-blue-500/40 bg-blue-500/10 hover:bg-blue-500/20 text-blue-300 font-medium cursor-pointer disabled:opacity-50"
                                >
                                  إرسال بالخاص
                                </button>
                              )}
                              {inv.status === 'pending' && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={async () => {
                                    setBusy(true);
                                    try {
                                      await adminMarkInvoicePaidApi(inv.id);
                                      showOk(`تم تأكيد دفع الطلب ${inv.orderNumber} وتفعيل الاشتراك وإرسال رسالة ديسكورد.`);
                                      await loadInvoices();
                                      await loadOverview();
                                    } catch (err) {
                                      showErr(err, 'تعذر تأكيد الدفع.');
                                    } finally {
                                      setBusy(false);
                                    }
                                  }}
                                  className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-medium cursor-pointer disabled:opacity-50"
                                >
                                  تأكيد الدفع وتفعيل
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="bg-[#11151E] border border-[#1E2534] rounded-xl p-5 space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-white">توليد كود أو مجموعة أكواد تفعيل مخصصة</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                اختر الباقة وعدد البوتات والمدة وعدد الأكواد. القوالب الجاهزة مخفية افتراضياً لمن يستخدم الكود إلا إذا فعّلت الخيار بالأسفل.
              </p>
            </div>
            <form onSubmit={handleGenerateCode} className="space-y-3">
              <div className="grid grid-cols-2 md:grid-cols-12 gap-3">
                <div className="col-span-2 md:col-span-3">
                  <label className="block text-xs text-slate-400 mb-1">الباقة</label>
                  <select
                    value={codePlanId}
                    onChange={(e) => {
                      const nextId = e.target.value as PlanId;
                      setCodePlanId(nextId);
                      const matched = data.plans.find((p) => p.id === nextId);
                      if (matched) setCodeMaxBots(matched.maxBots);
                    }}
                    className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs text-white"
                  >
                    {data.plans.map((p) => (
                      <option key={p.id} value={p.id}>{p.nameAr}</option>
                    ))}
                  </select>
                </div>
                <div className="col-span-1 md:col-span-2">
                  <label className="block text-xs text-slate-400 mb-1">عدد البوتات</label>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={codeMaxBots}
                    onChange={(e) => setCodeMaxBots(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs font-mono text-white"
                    dir="ltr"
                  />
                </div>
                <div className="col-span-1 md:col-span-2">
                  <label className="block text-xs text-slate-400 mb-1">المدة (يوم)</label>
                  <input
                    type="number"
                    min={1}
                    max={3650}
                    value={codeDays}
                    onChange={(e) => setCodeDays(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs font-mono text-white"
                    dir="ltr"
                  />
                </div>
                <div className="col-span-1 md:col-span-2">
                  <label className="block text-xs text-slate-400 mb-1">عدد الأكواد</label>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={codeQuantity}
                    onChange={(e) => setCodeQuantity(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs font-mono text-white"
                    dir="ltr"
                  />
                </div>
                <div className="col-span-1 md:col-span-3">
                  <label className="block text-xs text-slate-400 mb-1">ملاحظة</label>
                  <input
                    type="text"
                    value={codeNote}
                    onChange={(e) => setCodeNote(e.target.value)}
                    placeholder="دفعة عملاء..."
                    className="w-full px-3 py-2 rounded-lg bg-[#070A0F] border border-[#283246] text-xs text-white"
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={codeAllowTemplates}
                    onChange={(e) => setCodeAllowTemplates(e.target.checked)}
                    className="accent-blue-600"
                  />
                  <span>إظهار متجر القوالب الجاهزة لصاحب الكود (إيقاف = بدون قوالب جاهزة)</span>
                </label>
                <button
                  type="submit"
                  disabled={busy}
                  className="py-2 px-5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>{codeQuantity > 1 ? `توليد ${codeQuantity} كود` : 'توليد كود'}</span>
                </button>
              </div>
            </form>

            {lastBatchCodes.length > 0 && (
              <div className="p-4 rounded-lg bg-[#0A0E16] border border-blue-500/30 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-blue-300">
                    الأكواد المولّدة للتو ({lastBatchCodes.length}):
                  </span>
                  <button
                    type="button"
                    onClick={() => copyText('batch', lastBatchCodes.join('\n'))}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-medium cursor-pointer"
                  >
                    {copiedKey === 'batch' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedKey === 'batch' ? 'تم النسخ' : 'نسخ الكل'}</span>
                  </button>
                </div>
                <textarea
                  readOnly
                  dir="ltr"
                  rows={Math.min(6, Math.max(2, lastBatchCodes.length))}
                  value={lastBatchCodes.join('\n')}
                  className="w-full p-2.5 rounded bg-[#070A0F] border border-[#1E2534] font-mono text-xs text-slate-200 focus:outline-none"
                />
              </div>
            )}

            <div className="divide-y divide-[#1E2534] border-t border-[#1E2534] pt-2">
              {data.codes.map((c) => (
                <div key={c.code} className="py-3 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="font-mono text-xs font-semibold text-white" dir="ltr">{c.code}</p>
                    <p className="text-[11px] text-slate-400">
                      {getPlanName(c.planId)} · {c.maxBots ?? (data.plans.find((p) => p.id === c.planId)?.maxBots || 0)} بوت · {c.durationDays} يوم ·{' '}
                      <span className={c.allowTemplates ? 'text-blue-400' : 'text-amber-400'}>
                        {c.allowTemplates ? 'مع قوالب جاهزة' : 'بدون قوالب جاهزة'}
                      </span>{' '}
                      · {c.isUsed ? `مستخدم بواسطة ${c.usedBy}` : 'متاح للاستخدام'}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => copyText(c.code, c.code)}
                      className="p-2 rounded-lg border border-[#283246] text-slate-300 hover:text-white cursor-pointer"
                    >
                      {copiedKey === c.code ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                    {!c.isUsed && (
                      <button
                        type="button"
                        onClick={async () => {
                          await adminDeleteCodeApi(c.code);
                          await loadOverview();
                        }}
                        className="p-2 rounded-lg border border-red-500/35 text-red-400 hover:bg-red-500/15 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* ================= FULL DISCORD USER DOSSIER MODAL ================= */}
      {dossierUser && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-[#11151E] border border-[#1E2534] rounded-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto">
            {/* Discord Banner */}
            <div
              className="h-28 relative"
              style={{
                backgroundColor: dossierUser.profile.bannerColor || '#1D2B44',
                backgroundImage: dossierUser.profile.bannerUrl ? `url(${dossierUser.profile.bannerUrl})` : undefined,
                backgroundSize: 'cover',
                backgroundPosition: 'center',
              }}
            >
              <button
                type="button"
                onClick={() => setDossierUser(null)}
                className="absolute top-3 left-3 p-2 rounded-lg bg-black/50 text-white hover:bg-black/75 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-6 pb-6">
              <div className="-mt-10 mb-4 flex items-end justify-between gap-4">
                <img
                  src={dossierUser.profile.avatarUrl}
                  alt={dossierUser.profile.globalName}
                  className="w-20 h-20 rounded-full border-4 border-[#11151E] object-cover bg-[#0A0D12]"
                  referrerPolicy="no-referrer"
                />
                <div className="flex items-center gap-2">
                  {dossierUser.isOwner && <span className="text-xs font-medium text-blue-400">المالك الأساسي</span>}
                  {!dossierUser.isOwner && dossierUser.isAdmin && <span className="text-xs font-medium text-emerald-400">عضو إدارة</span>}
                  {dossierUser.isBanned && <span className="text-xs font-medium text-red-400">محظور</span>}
                </div>
              </div>

              <h2 className="text-xl font-bold text-white">{dossierUser.profile.globalName}</h2>
              <p className="text-xs font-mono text-slate-400 mb-5" dir="ltr">
                @{dossierUser.profile.username}
                {dossierUser.profile.discriminator !== '0' ? `#${dossierUser.profile.discriminator}` : ''} · {dossierUser.profile.discordId}
              </p>

              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-[#0A0E16] border border-[#1E2534] rounded-xl p-4 mb-5">
                <div>
                  <dt className="text-slate-500 mb-0.5">البريد الإلكتروني</dt>
                  <dd className="text-slate-100 font-mono break-all" dir="ltr">
                    {dossierUser.profile.email || 'غير متوفر'}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500 mb-0.5">توثيق البريد / المصادقة الثنائية</dt>
                  <dd className="text-slate-100">
                    {dossierUser.profile.verified ? 'موثّق' : 'غير موثّق'} ·{' '}
                    {dossierUser.profile.mfaEnabled ? 'MFA مفعّل' : 'MFA غير مفعّل'}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500 mb-0.5">اشتراك Nitro</dt>
                  <dd className="text-slate-100">{getPremiumTypeLabel(dossierUser.profile.premiumType)}</dd>
                </div>
                <div>
                  <dt className="text-slate-500 mb-0.5">لغة الحساب (Locale)</dt>
                  <dd className="text-slate-100 font-mono" dir="ltr">{dossierUser.profile.locale || '—'}</dd>
                </div>
                <div>
                  <dt className="text-slate-500 mb-0.5">تاريخ إنشاء حساب ديسكورد</dt>
                  <dd className="text-slate-100">{formatDateAr(dossierUser.profile.accountCreatedAtMs)}</dd>
                </div>
                <div>
                  <dt className="text-slate-500 mb-0.5">عدد تسجيلات الدخول / آخر دخول</dt>
                  <dd className="text-slate-100">
                    {dossierUser.profile.loginCount} · {formatDateAr(dossierUser.profile.lastLoginAtMs)}
                  </dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-slate-500 mb-1">شارات ديسكورد (Flags)</dt>
                  <dd className="text-slate-200">
                    {decodeDiscordFlags(dossierUser.profile.publicFlags).join(' · ') || 'لا توجد شارات عامة'}
                  </dd>
                </div>
              </dl>

              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setSubTargetId(dossierUser.profile.discordId);
                    setTab('clients');
                    setDossierUser(null);
                  }}
                  className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer"
                >
                  تعديل/تفعيل الاشتراك
                </button>
                {!dossierUser.isOwner && !dossierUser.isBanned && (
                  <button
                    type="button"
                    onClick={() => handleQuickBan(dossierUser.profile.discordId, dossierUser.profile.globalName)}
                    className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-medium cursor-pointer"
                  >
                    حظر الحساب فوراً
                  </button>
                )}
                {dossierUser.isBanned && (
                  <button
                    type="button"
                    onClick={async () => {
                      await handleUnban(dossierUser.profile.discordId);
                      setDossierUser(null);
                    }}
                    className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium cursor-pointer"
                  >
                    فك الحظر
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================= ADMIN BOT INSPECT MODAL ================= */}
      {inspectBot && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-[#11151E] border border-[#1E2534] rounded-xl w-full max-w-3xl max-h-[90vh] overflow-y-auto p-6 space-y-5">
            <div className="flex items-start justify-between gap-4 border-b border-[#1E2534] pb-4">
              <div>
                <h2 className="text-lg font-bold text-white">{inspectBot.bot.name}</h2>
                <p className="text-xs text-slate-400">
                  المالك: {inspectBot.bot.owner?.globalName || inspectBot.bot.ownerId} ({inspectBot.bot.ownerId})
                </p>
              </div>
              <button type="button" onClick={() => setInspectBot(null)} className="p-1.5 text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => handleBotPower(inspectBot.bot, 'start')}
                className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium cursor-pointer"
              >
                تشغيل
              </button>
              <button
                type="button"
                onClick={() => handleBotPower(inspectBot.bot, 'restart')}
                className="px-3.5 py-2 rounded-lg bg-[#1A2232] border border-[#2B3750] text-white text-xs cursor-pointer"
              >
                إعادة تشغيل
              </button>
              <button
                type="button"
                onClick={() => handleBotPower(inspectBot.bot, 'stop')}
                className="px-3.5 py-2 rounded-lg bg-amber-600/20 border border-amber-500/40 text-amber-300 text-xs cursor-pointer"
              >
                إيقاف
              </button>
              <button
                type="button"
                onClick={() => {
                  setTransferBot(inspectBot.bot);
                  setTransferTargetId('');
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600/20 border border-blue-500/40 text-blue-300 text-xs cursor-pointer"
              >
                <ArrowLeftRight className="w-3.5 h-3.5" />
                <span>نقل الملكية</span>
              </button>
              <button
                type="button"
                onClick={() => handleDeleteBot(inspectBot.bot)}
                className="px-3.5 py-2 rounded-lg bg-red-600/20 border border-red-500/40 text-red-300 text-xs cursor-pointer"
              >
                حذف البوت
              </button>
            </div>

            {/* Real Discord Servers / Guilds the bot is in */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-xs font-semibold text-white">
                  السيرفرات الداخلة ({guildsByBotId[inspectBot.bot.id]?.guildCount || 0})
                </h3>
                {guildsByBotId[inspectBot.bot.id]?.botInviteUrl && (
                  <a
                    href={guildsByBotId[inspectBot.bot.id].botInviteUrl!}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] text-blue-400 hover:text-blue-300"
                  >
                    <span>رابط إضافة البوت</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
              {(() => {
                const info = guildsByBotId[inspectBot.bot.id];
                if (!info) return <p className="text-xs text-slate-500">جاري جلب السيرفرات...</p>;
                if (info.status !== 'ok') {
                  return <p className="text-xs text-amber-400">{info.message}</p>;
                }
                if (info.guilds.length === 0) {
                  return <p className="text-xs text-slate-500">البوت غير داخل أي سيرفر حالياً.</p>;
                }
                return (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {info.guilds.map((g) => (
                      <a
                        key={g.id}
                        href={g.inviteUrl || g.channelUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center justify-between gap-2.5 p-2.5 rounded-lg bg-[#070A0F] hover:bg-[#141C2B] border border-[#1E2534] transition-colors"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {g.iconUrl ? (
                            <img
                              src={g.iconUrl}
                              alt={g.name}
                              className="w-9 h-9 rounded-full border border-[#283246] object-cover shrink-0"
                              referrerPolicy="no-referrer"
                            />
                          ) : (
                            <span className="w-9 h-9 rounded-full bg-blue-600/20 text-blue-300 text-xs font-bold flex items-center justify-center shrink-0">
                              {g.name.slice(0, 2)}
                            </span>
                          )}
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-white truncate">{g.name}</p>
                            <p className="text-[10px] font-mono text-slate-500 truncate" dir="ltr">
                              {g.id} · {g.inviteUrl ? 'دعوة مباشرة' : 'رابط السيرفر'}
                            </p>
                          </div>
                        </div>
                        <ExternalLink className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                      </a>
                    ))}
                  </div>
                );
              })()}
            </div>

            <div>
              <h3 className="text-xs font-semibold text-white mb-2">متغيرات البيئة ({inspectBot.envVars.length})</h3>
              <div className="bg-[#070A0F] border border-[#1E2534] rounded-lg divide-y divide-[#1E2534] font-mono text-xs" dir="ltr">
                {inspectBot.envVars.map((ev) => (
                  <div key={ev.id} className="px-3 py-2 flex items-center justify-between">
                    <span className="text-amber-300">{ev.key}</span>
                    <span className="text-slate-400">{ev.hasValue ? ev.maskedValue : '(empty)'}</span>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <h3 className="text-xs font-semibold text-white mb-2">الملفات ({inspectBot.files.length})</h3>
              <div className="flex flex-wrap gap-2" dir="ltr">
                {inspectBot.files.map((f) => (
                  <span key={f.id} className="px-2.5 py-1 rounded bg-[#070A0F] border border-[#1E2534] font-mono text-xs text-slate-300">
                    {f.path}
                  </span>
                ))}
              </div>
            </div>

            <div>
              <h3 className="text-xs font-semibold text-white mb-2">آخر السجلات ({inspectBot.logs.length})</h3>
              <div className="bg-[#070A0F] border border-[#1E2534] rounded-lg p-3 h-44 overflow-y-auto font-mono text-[11px] space-y-1 text-left" dir="ltr">
                {inspectBot.logs.slice(-40).map((l) => (
                  <div key={l.id} className="text-slate-300">
                    <span className="text-slate-500">[{l.level}]</span> {l.message}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
      {/* ================= ADMIN BOT TRANSFER MODAL ================= */}
      {transferBot && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleTransferBot}
            className="bg-[#11151E] border border-[#1E2534] rounded-xl w-full max-w-md p-6 space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-white flex items-center gap-2">
                  <ArrowLeftRight className="w-4 h-4 text-amber-400" />
                  <span>نقل ملكية بوت (إدارة)</span>
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  {transferBot.name} · المالك الحالي:{' '}
                  <span className="font-mono text-slate-200" dir="ltr">{transferBot.ownerId}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTransferBot(null)}
                className="p-1 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="block text-xs text-slate-300 mb-1.5">Discord ID المستلم الجديد</label>
              <input
                type="text"
                dir="ltr"
                autoFocus
                value={transferTargetId}
                onChange={(e) => setTransferTargetId(e.target.value.replace(/[^\d]/g, '').slice(0, 20))}
                placeholder="985585138463289344"
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#070A0F] border border-[#283246] text-sm font-mono text-white focus:outline-none focus:border-amber-500"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setTransferBot(null)}
                className="px-4 py-2 rounded-lg border border-[#283246] text-slate-300 text-xs cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-5 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
              >
                {busy ? 'جاري النقل...' : 'تأكيد النقل فوراً'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
