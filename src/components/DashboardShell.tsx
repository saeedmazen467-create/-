import { useEffect, useState, type FormEvent } from 'react';
import {
  Activity,
  Archive,
  ArrowLeftRight,
  ArrowRight,
  BookOpen,
  Check,
  Copy,
  CreditCard,
  ExternalLink,
  Gauge,
  Gift,
  KeyRound,
  LayoutGrid,
  LifeBuoy,
  LogOut,
  Menu,
  Play,
  Plus,
  Receipt,
  Search,
  Server,
  Shield,
  Square,
  Store,
  Wallet,
  X,
} from 'lucide-react';
import JSZip from 'jszip';
import type {
  BillingStatusResponse,
  BotRuntime,
  BotStatus,
  BotTemplate,
  DiscordBotDoc,
  DiscordUserProfile,
  FileLanguage,
  PlanSpec,
  SubscriptionDoc,
} from '../types/hosting';
import {
  BOT_STATUS_LABELS,
  canCreateBot,
  detectLanguageFromPath,
  filterBots,
  formatUptime,
  getPlanMonthlySar,
  getRemainingDays,
  isValidActivationCodeFormat,
  normalizeActivationCode,
  RUNTIME_LABELS,
  sanitizeIdSegment,
  validateFilePath,
} from '../utils/hostingLogic';
import { TEMPLATE_STORE_ITEMS, type TemplateStoreItem } from '../utils/codeTools';
import {
  bulkBotsPowerApi,
  createBillingCheckoutApi,
  createBotApi,
  fetchBillingStatusApi,
  fetchMyBots,
  payWithWalletApi,
  redeemCodeApi,
  topupWalletApi,
  transferBotOwnershipApi,
  updateBotPowerApi,
  verifyMyInvoiceApi,
} from '../services/apiClient';
import { isValidDiscordSnowflake } from '../utils/accessControl';
import { CreateBotModal } from './CreateBotModal';
import { BotDetailConsole } from './BotDetailConsole';
import { AdminPanel } from './AdminPanel';
import { PublicStatusModal } from './PublicStatusModal';
import { QuickStartGuideModal } from './QuickStartGuideModal';
import { SupportTicketsView } from './SupportTicketsView';

type HubView = 'panels' | 'status' | 'templates' | 'tickets' | 'quotas' | 'admin';

interface DashboardShellProps {
  user: DiscordUserProfile;
  plans: PlanSpec[];
  onPlansChanged: (plans: PlanSpec[]) => void;
  subscription: SubscriptionDoc | null;
  isOwner: boolean;
  isAdmin: boolean;
  liveBotsTick?: number;
  liveBillingTick?: number;
  liveAdminTick?: number;
  liveTicketsTick?: number;
  autoOpenAdminTick?: number;
  onRefreshAuth: () => Promise<void>;
  onSignOut: () => void;
  onBackHome: () => void;
}

export function DashboardShell({
  user,
  plans,
  onPlansChanged,
  subscription,
  isOwner,
  isAdmin,
  liveBotsTick = 0,
  liveBillingTick = 0,
  liveAdminTick = 0,
  liveTicketsTick = 0,
  autoOpenAdminTick = 0,
  onRefreshAuth,
  onSignOut,
  onBackHome,
}: DashboardShellProps) {
  const [view, setView] = useState<HubView>('panels');
  const [mobileDrawer, setMobileDrawer] = useState(false);
  const [bots, setBots] = useState<DiscordBotDoc[]>([]);
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [deployingTplId, setDeployingTplId] = useState<string | null>(null);
  const [hubNotice, setHubNotice] = useState<string | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | BotStatus>('all');

  // Extend subscription code
  const [extendCode, setExtendCode] = useState('');
  const [extendNotice, setExtendNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [extending, setExtending] = useState(false);

  // Quick ownership transfer modal
  const [transferTargetBot, setTransferTargetBot] = useState<DiscordBotDoc | null>(null);
  const [transferDiscordId, setTransferDiscordId] = useState('');
  const [transferBusy, setTransferBusy] = useState(false);
  const [transferErr, setTransferErr] = useState<string | null>(null);
  const [hubOkNotice, setHubOkNotice] = useState<string | null>(null);

  // Billing & automated renewal / prorated upgrade state
  const [billing, setBilling] = useState<BillingStatusResponse | null>(null);
  const [billingBusyKey, setBillingBusyKey] = useState<string | null>(null);
  const [billingNotice, setBillingNotice] = useState<{ type: 'ok' | 'err'; text: string; invoiceUrl?: string } | null>(null);

  // Wallet, Referral, Quick Start Guide & Server Status modals
  const [walletTopupAmount, setWalletTopupAmount] = useState('50');
  const [refCopied, setRefCopied] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [statusModalOpen, setStatusModalOpen] = useState(false);

  const reloadBots = async () => {
    try {
      const res = await fetchMyBots();
      setBots(res.bots);
    } catch {
      // handled gracefully
    }
  };

  const reloadBilling = async () => {
    try {
      const res = await fetchBillingStatusApi();
      setBilling(res);
    } catch {
      // ignore gracefully
    }
  };

  useEffect(() => {
    void reloadBots();
    void reloadBilling();
  }, [user.discordId]);

  useEffect(() => {
    if (view === 'quotas') {
      void reloadBilling();
    }
  }, [view]);

  // Silent real-time reloads pushed from server SSE
  useEffect(() => {
    if (liveBotsTick > 0) void reloadBots();
  }, [liveBotsTick]);

  useEffect(() => {
    if (liveBillingTick > 0) void reloadBilling();
  }, [liveBillingTick]);

  // Immediately leave admin view if owner revokes staff role
  useEffect(() => {
    if (!isAdmin && view === 'admin') {
      setView('panels');
    }
  }, [isAdmin, view]);

  // Immediately reveal admin panel when promoted to staff while online
  useEffect(() => {
    if (autoOpenAdminTick > 0 && isAdmin) {
      setSelectedBotId(null);
      setView('admin');
      setHubOkNotice('تمت ترقية حسابك إلى الإدارة — تم فتح لوحة الإدارة تلقائياً.');
    }
  }, [autoOpenAdminTick, isAdmin]);

  const handleBillingCheckout = async (
    key: string,
    payload: { planId: 'starter' | 'pro' | 'enterprise'; billingCycle: 'monthly' | 'quarterly' | 'yearly'; type: 'new' | 'renew' | 'upgrade' },
  ) => {
    setBillingNotice(null);
    setBillingBusyKey(key);
    try {
      const res = await createBillingCheckoutApi(payload);
      await reloadBilling();
      if (res.checkoutUrl && /^https?:\/\//i.test(res.checkoutUrl)) {
        window.location.href = res.checkoutUrl;
        return;
      }
      setBillingNotice({
        type: 'ok',
        text: `تم إنشاء الفاتورة رقم ${res.invoice.orderNumber}. افتح الفاتورة أو فعّل مفتاح متجر Zero (ZERO_API_KEY) في .env للتحويل التلقائي لصفحة الدفع.`,
        invoiceUrl: res.invoiceUrl,
      });
    } catch (err) {
      setBillingNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذر إنشاء رابط الدفع الآن.',
      });
    } finally {
      setBillingBusyKey(null);
    }
  };

  const handleWalletTopup = async (amountSar: number) => {
    if (!Number.isFinite(amountSar) || amountSar < 5 || amountSar > 10000) {
      setBillingNotice({ type: 'err', text: 'يرجى إدخال مبلغ شحن صحيح بين 5 و 10,000 ر.س.' });
      return;
    }
    setBillingNotice(null);
    setBillingBusyKey(`topup-${amountSar}`);
    try {
      const res = await topupWalletApi(amountSar);
      await reloadBilling();
      if (res.checkoutUrl && /^https?:\/\//i.test(res.checkoutUrl)) {
        window.location.href = res.checkoutUrl;
        return;
      }
      setBillingNotice({
        type: 'ok',
        text: `تم إنشاء فاتورة شحن المحفظة رقم ${res.invoice.orderNumber} بمبلغ ${amountSar.toFixed(2)} ر.س. افتح الفاتورة لإتمام السداد.`,
        invoiceUrl: res.invoiceUrl,
      });
    } catch (err) {
      setBillingNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذر إنشاء رابط شحن المحفظة.',
      });
    } finally {
      setBillingBusyKey(null);
    }
  };

  const handlePayWithWallet = async (
    key: string,
    payload: { planId: 'starter' | 'pro' | 'enterprise'; billingCycle: 'monthly' | 'quarterly' | 'yearly'; type: 'new' | 'renew' | 'upgrade' },
  ) => {
    setBillingNotice(null);
    setBillingBusyKey(key);
    try {
      const res = await payWithWalletApi(payload);
      await reloadBilling();
      await onRefreshAuth();
      setBillingNotice({
        type: 'ok',
        text: `تم الدفع من المحفظة بنجاح وتفعيل اشتراكك! رصيدك المتبقي: ${res.walletBalanceSar.toFixed(2)} ر.س.`,
      });
    } catch (err) {
      setBillingNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذر الدفع من المحفظة.',
      });
    } finally {
      setBillingBusyKey(null);
    }
  };

  const selectedBot = bots.find((b) => b.id === selectedBotId) || null;
  const onlineCount = bots.filter((b) => b.status === 'online').length;
  const usedRamMb = bots.reduce((acc, b) => acc + b.ramLimitMb, 0);
  const maxBots = subscription?.maxBots ?? (isAdmin ? 20 : 0);
  const remainingDays = isAdmin && !subscription ? 999 : getRemainingDays(subscription);
  const hasOwnActivePlan = isAdmin || Boolean(subscription && subscription.status === 'active' && remainingDays > 0);
  const isCollabOnly = !hasOwnActivePlan;

  useEffect(() => {
    if (isCollabOnly) return;
    try {
      if (!window.localStorage.getItem('q1_guide_seen')) {
        setGuideOpen(true);
      }
    } catch {
      // ignore storage errors
    }
  }, [isCollabOnly]);

  const closeGuideModal = () => {
    setGuideOpen(false);
    try {
      window.localStorage.setItem('q1_guide_seen', '1');
    } catch {
      // ignore storage errors
    }
  };
  const planName = subscription
    ? plans.find((p) => p.id === subscription.planId)?.nameAr || subscription.planId
    : isOwner
      ? 'مالك المنصة'
      : isAdmin
        ? 'إدارة المنصة'
        : 'مطور مشترك';

  const filteredBots = filterBots(bots, searchQuery, statusFilter);

  const handleCreateBot = async (payload: {
    name: string;
    description: string;
    runtime: BotRuntime;
    template: BotTemplate;
    clientId: string;
    startCommand: string;
    ramLimitMb: number;
    cpuLimitPct: number;
    autoRestart: boolean;
    initialFiles?: { id: string; path: string; language: FileLanguage; content: string }[];
  }) => {
    const res = await createBotApi(payload);
    setBots((prev) => [res.bot, ...prev]);
    setSelectedBotId(res.bot.id);
    setView('panels');
  };

  const handleDeployTemplate = async (tpl: TemplateStoreItem) => {
    setHubNotice(null);
    const quota = canCreateBot(subscription, isAdmin, bots.length, tpl.ramMb, usedRamMb);
    if (!quota.allowed) {
      setHubNotice(quota.reason || 'وصلت للحد الأقصى من الباقات.');
      return;
    }
    setDeployingTplId(tpl.id);
    try {
      await handleCreateBot({
        name: tpl.nameAr,
        description: tpl.descriptionAr,
        runtime: tpl.runtime,
        template: tpl.template,
        clientId: '',
        startCommand: tpl.runtime === 'python312' ? 'python3 main.py' : tpl.runtime === 'bun1' ? 'bun run index.ts' : 'node bot.js',
        ramLimitMb: tpl.ramMb,
        cpuLimitPct: 100,
        autoRestart: true,
        initialFiles: tpl.files,
      });
    } finally {
      setDeployingTplId(null);
    }
  };

  const handleQuickZipNewBot = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setHubNotice(null);
    const quota = canCreateBot(subscription, isAdmin, bots.length, 512, usedRamMb);
    if (!quota.allowed) {
      setHubNotice(quota.reason || 'لا يمكن إنشاء لوحة جديدة حالياً.');
      return;
    }
    try {
      const zip = await JSZip.loadAsync(file);
      const parsedFiles: { id: string; path: string; language: FileLanguage; content: string }[] = [];
      const entries = Object.values(zip.files).filter(
        (z) => !z.dir && !z.name.includes('node_modules/') && !z.name.includes('.git/') && !z.name.startsWith('__MACOSX'),
      );
      for (const entry of entries.slice(0, 20)) {
        const text = await entry.async('string');
        if (text.length > 60000) continue;
        const cleanPath = entry.name.replace(/^\/+/, '').slice(0, 120);
        if (!cleanPath || validateFilePath(cleanPath)) continue;
        parsedFiles.push({
          id: sanitizeIdSegment(cleanPath),
          path: cleanPath,
          language: detectLanguageFromPath(cleanPath),
          content: text,
        });
      }
      const isPy = parsedFiles.some((f) => f.path.endsWith('.py'));
      const entryFile = parsedFiles.find((f) => /^(bot|index|main)\.(js|py|ts)$/.test(f.path));
      await handleCreateBot({
        name: file.name.replace(/\.zip$/i, '').slice(0, 50) || 'بوت مستورد',
        description: `مشروع مستورد من ${file.name} (${parsedFiles.length} ملف)`,
        runtime: isPy ? 'python312' : 'nodejs20',
        template: 'custom',
        clientId: '',
        startCommand: entryFile ? (isPy ? `python3 ${entryFile.path}` : `node ${entryFile.path}`) : isPy ? 'python3 main.py' : 'node bot.js',
        ramLimitMb: 512,
        cpuLimitPct: 100,
        autoRestart: true,
        initialFiles: parsedFiles,
      });
    } catch {
      setHubNotice('تعذر قراءة ملف ZIP. يرجى التأكد من سلامة الأرشيف.');
    }
  };

  const handleBulkPower = async (nextStatus: BotStatus) => {
    if (bots.length === 0) return;
    setBulkBusy(true);
    try {
      await bulkBotsPowerApi(nextStatus);
      await reloadBots();
    } finally {
      setBulkBusy(false);
    }
  };

  const handleExtendSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setExtendNotice(null);
    const cleaned = normalizeActivationCode(extendCode);
    if (!isValidActivationCodeFormat(cleaned)) {
      setExtendNotice({ type: 'err', text: 'صيغة كود التفعيل غير صحيحة.' });
      return;
    }
    setExtending(true);
    try {
      const res = await redeemCodeApi(cleaned);
      setExtendCode('');
      const updatedPlanName = plans.find((p) => p.id === res.planId)?.nameAr || res.planId;
      setExtendNotice({
        type: 'ok',
        text: `تم تمديد/ترقية الاشتراك إلى باقة ${updatedPlanName} لمدة ${res.durationDays} يوماً.`,
      });
      await onRefreshAuth();
    } catch (err) {
      setExtendNotice({ type: 'err', text: err instanceof Error ? err.message : 'تعذر تفعيل الكود.' });
    } finally {
      setExtending(false);
    }
  };

  const canUseTemplates = !isCollabOnly && (isAdmin || subscription?.allowTemplates !== false);

  const navItems: { id: HubView; label: string; icon: typeof Server; count?: number }[] = isCollabOnly
    ? [
        { id: 'panels', label: 'لوحات البوتات', icon: Server, count: bots.length },
        { id: 'quotas', label: 'الاشتراك والفواتير', icon: CreditCard },
      ]
    : [
        { id: 'panels', label: 'لوحات البوتات', icon: Server, count: bots.length },
        { id: 'status', label: 'حالة وجاهزية البوتات', icon: Activity },
        ...(canUseTemplates
          ? [{ id: 'templates' as const, label: 'متجر القوالب الجاهزة', icon: Store, count: TEMPLATE_STORE_ITEMS.length }]
          : []),
        { id: 'tickets', label: 'تذاكر الدعم الفني', icon: LifeBuoy },
        { id: 'quotas', label: 'الاشتراك والفواتير', icon: CreditCard },
        ...(isAdmin ? [{ id: 'admin' as const, label: 'لوحة الإدارة', icon: Shield }] : []),
      ];

  const handleNav = (id: HubView) => {
    setView(id);
    setSelectedBotId(null);
    setMobileDrawer(false);
    setHubNotice(null);
  };

  const SidebarContent = (
    <div className="flex flex-col h-full bg-[#0C1018]">
      {/* Brand Lockup */}
      <div className="h-14 px-4 border-b border-[#1D2433] flex items-center justify-between">
        <button
          type="button"
          onClick={onBackHome}
          className="inline-flex items-center gap-2 text-base font-bold tracking-tight text-white hover:text-blue-400 transition-colors cursor-pointer"
        >
          <span className="w-6 h-6 rounded bg-blue-600/20 border border-blue-500/40 text-blue-400 flex items-center justify-center">
            <LayoutGrid className="w-3.5 h-3.5" />
          </span>
          <span dir="ltr">Q1 Host</span>
        </button>
        <button
          type="button"
          aria-label="إغلاق القائمة"
          onClick={() => setMobileDrawer(false)}
          className="lg:hidden p-1 text-slate-400 hover:text-white cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-4">
        {/* Main Nav */}
        <nav className="space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = !selectedBot && view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNav(item.id)}
                className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#182032] text-white border border-[#2B3752]'
                    : 'text-slate-400 hover:text-white hover:bg-[#131824] border border-transparent'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </span>
                {typeof item.count === 'number' && (
                  <span className="font-mono text-[11px] text-slate-500 tabular-nums">{item.count}</span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Primary Create & Import Actions (hidden for collaborator-only accounts without a plan) */}
        {!isCollabOnly && (
          <div className="space-y-2 pt-1">
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="w-full py-2.5 px-3 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>إنشاء لوحة بوت جديدة</span>
            </button>
            <label className="w-full py-2.5 px-3 rounded-lg bg-[#0F1B1A] hover:bg-[#142624] border border-emerald-500/30 text-emerald-300 text-xs font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer">
              <Archive className="w-3.5 h-3.5" />
              <span>استيراد مشروع ZIP</span>
              <input type="file" accept=".zip" className="hidden" onChange={handleQuickZipNewBot} />
            </label>
          </div>
        )}

        {/* Quick Switcher Section matching Screenshot 2 */}
        <div className="pt-3 border-t border-[#1D2433]">
          <div className="flex items-center justify-between px-2 mb-2 text-[11px] text-slate-500">
            <span>التبديل السريع</span>
            <span className="font-mono tabular-nums">{onlineCount} نشط</span>
          </div>
          <div className="space-y-1">
            {bots.length === 0 ? (
              <p className="px-2 py-2 text-[11px] text-slate-600">لا توجد لوحات بعد</p>
            ) : (
              bots.slice(0, 8).map((bot) => {
                const active = selectedBotId === bot.id;
                const rtTag = bot.runtime === 'python312' ? 'PY' : bot.runtime === 'bun1' ? 'TS' : 'JS';
                return (
                  <button
                    key={bot.id}
                    type="button"
                    onClick={() => {
                      setSelectedBotId(bot.id);
                      setMobileDrawer(false);
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs transition-colors cursor-pointer ${
                      active ? 'bg-[#182032] text-white' : 'text-slate-300 hover:bg-[#131824]'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          bot.status === 'online' ? 'bg-emerald-400' : 'bg-slate-600'
                        }`}
                      />
                      <span className="truncate">{bot.name}</span>
                    </span>
                    <span className="font-mono text-[10px] text-slate-500 shrink-0">{rtTag}</span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Bottom Footer matching Screenshot 2 */}
      <div className="p-3 border-t border-[#1D2433] space-y-2">
        <div className="flex items-center justify-between gap-2 px-2 py-1 text-xs">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src={user.avatarUrl}
              alt={user.globalName}
              className="w-8 h-8 rounded-full border border-[#283246] object-cover shrink-0"
              referrerPolicy="no-referrer"
            />
            <div className="min-w-0">
              <p className="text-slate-200 font-medium truncate">{user.globalName || user.username}</p>
              <p className="text-[11px] text-blue-400 truncate">
                {planName} · {isAdmin && !subscription ? 'صلاحية كاملة' : isCollabOnly ? 'بدون باقة' : `${remainingDays}ي`}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="تسجيل الخروج"
            onClick={onSignOut}
            className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-[#171D2A] cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => setStatusModalOpen(true)}
            className="py-1.5 px-2 rounded-lg bg-[#121722] hover:bg-[#182032] border border-[#232C3E] text-[11px] text-emerald-400 flex items-center justify-center gap-1 cursor-pointer"
          >
            <Activity className="w-3 h-3" />
            <span>حالة الخوادم</span>
          </button>
          {!isCollabOnly && (
            <button
              type="button"
              onClick={() => setGuideOpen(true)}
              className="py-1.5 px-2 rounded-lg bg-[#121722] hover:bg-[#182032] border border-[#232C3E] text-[11px] text-blue-300 flex items-center justify-center gap-1 cursor-pointer"
            >
              <BookOpen className="w-3 h-3" />
              <span>دليل البداية</span>
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={onBackHome}
          className="w-full py-2 px-3 rounded-lg bg-[#121722] hover:bg-[#182032] border border-[#232C3E] text-xs text-slate-300 flex items-center justify-center gap-2 cursor-pointer"
        >
          <ArrowRight className="w-3.5 h-3.5" />
          <span>الموقع</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#0A0D12] text-slate-100 flex">
      {/* Desktop Persistent Sidebar (Right side in RTL) */}
      <aside className="hidden lg:block w-[260px] shrink-0 border-l border-[#1D2433] sticky top-0 h-screen">
        {SidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileDrawer && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-[270px] border-l border-[#1D2433] h-full shadow-2xl">
            {SidebarContent}
          </div>
          <div className="flex-1 bg-black/65" onClick={() => setMobileDrawer(false)} />
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Global Top Header (hidden when inside Bot IDE because BotDetailConsole renders its own power header) */}
        {!selectedBot && (
          <header className="sticky top-0 z-30 h-14 bg-[#0C1018]/95 backdrop-blur-md border-b border-[#1D2433] px-4 lg:px-6 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                aria-label="فتح القائمة"
                onClick={() => setMobileDrawer(true)}
                className="lg:hidden p-2 rounded-lg border border-[#1E2534] text-slate-200 cursor-pointer"
              >
                <Menu className="w-4 h-4" />
              </button>
              <span className="text-sm font-semibold text-white truncate">مركز إدارة اللوحات</span>
            </div>
            {!isCollabOnly && (
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>لوحة جديدة</span>
              </button>
            )}
          </header>
        )}

        <main className="flex-1 p-5 lg:p-8 max-w-[1320px] w-full mx-auto">
          {selectedBot ? (
            <BotDetailConsole
              bot={selectedBot}
              onBack={() => {
                setSelectedBotId(null);
                void reloadBots();
              }}
              onDeleted={() => {
                setSelectedBotId(null);
                void reloadBots();
              }}
              onTransferred={(botName, targetId) => {
                const removedId = selectedBot.id;
                setBots((prev) => prev.filter((b) => b.id !== removedId));
                setSelectedBotId(null);
                setHubNotice(null);
                setHubOkNotice(`تم نقل ملكية البوت "${botName}" إلى الآيدي ${targetId} بنجاح واختفى من حسابك.`);
              }}
              onBotUpdated={(updated) => {
                setBots((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
              }}
            />
          ) : view === 'admin' && isAdmin ? (
            <AdminPanel
              currentUser={user}
              isOwner={isOwner}
              liveSyncTick={liveAdminTick}
              liveTicketsTick={liveTicketsTick}
              onPlansChanged={onPlansChanged}
              onRefreshOwnBots={reloadBots}
            />
          ) : view === 'templates' && canUseTemplates ? (
            <div className="space-y-6">
              <div>
                <h1 className="text-2xl font-bold text-white tracking-tight">متجر القوالب الجاهزة</h1>
                <p className="text-sm text-slate-400 mt-1">
                  انشر بوت ديسكورد جاهزاً بملفاته الكاملة (<span className="font-mono">bot.js</span> · <span className="font-mono">package.json</span> · <span className="font-mono">database.json</span>) ثم أضف التوكن فقط.
                </p>
              </div>
              {hubNotice && (
                <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/25 text-xs text-red-300">
                  {hubNotice}
                </div>
              )}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {TEMPLATE_STORE_ITEMS.map((tpl) => (
                  <div
                    key={tpl.id}
                    className="bg-[#11151E] border border-[#1E2534] rounded-xl p-5 flex flex-col justify-between gap-4"
                  >
                    <div>
                      <div className="flex items-center justify-between text-xs text-slate-500 mb-2">
                        <span>{tpl.categoryAr}</span>
                        <span className="font-mono" dir="ltr">{RUNTIME_LABELS[tpl.runtime]}</span>
                      </div>
                      <h2 className="text-base font-bold text-white mb-1.5">{tpl.nameAr}</h2>
                      <p className="text-xs text-slate-400 leading-relaxed">{tpl.descriptionAr}</p>
                      <p className="mt-3 text-[11px] text-slate-500 font-mono" dir="ltr">
                        {tpl.files.map((f) => f.path).join(' · ')}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={deployingTplId === tpl.id}
                      onClick={() => handleDeployTemplate(tpl)}
                      className="w-full py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
                    >
                      {deployingTplId === tpl.id ? 'جاري تجهيز اللوحة...' : 'نشر القالب وفتح المحرر'}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : view === 'status' && !isCollabOnly ? (
            <div className="space-y-6">
              <div>
                <h1 className="text-2xl font-bold text-white tracking-tight">حالة وجاهزية البوتات</h1>
                <p className="text-sm text-slate-400 mt-1">متابعة سريعة لحالة التشغيل، الذاكرة، وزمن الاستجابة لكل لوحة.</p>
              </div>
              <div className="grid grid-cols-2 lg:grid-cols-4 border border-[#1E2534] rounded-xl bg-[#11151E] divide-x divide-x-reverse divide-[#1E2534]">
                <div className="p-5">
                  <p className="text-xs text-slate-400 mb-1">إجمالي اللوحات</p>
                  <p className="text-2xl font-bold text-white font-mono tabular-nums">{bots.length}</p>
                </div>
                <div className="p-5">
                  <p className="text-xs text-slate-400 mb-1">يعمل الآن</p>
                  <p className="text-2xl font-bold text-emerald-400 font-mono tabular-nums">{onlineCount}</p>
                </div>
                <div className="p-5">
                  <p className="text-xs text-slate-400 mb-1">المسموح بالباقة</p>
                  <p className="text-2xl font-bold text-white font-mono tabular-nums">{maxBots}</p>
                </div>
                <div className="p-5">
                  <p className="text-xs text-slate-400 mb-1">المتبقي في الاشتراك</p>
                  <p className="text-2xl font-bold text-blue-400 font-mono tabular-nums">
                    {isAdmin && !subscription ? '∞' : `${remainingDays}ي`}
                  </p>
                </div>
              </div>

              <div className="bg-[#11151E] border border-[#1E2534] rounded-xl overflow-x-auto">
                <table className="w-full text-sm min-w-[540px]">
                  <thead className="border-b border-[#1E2534] text-xs text-slate-400">
                    <tr>
                      <th className="text-right font-medium px-5 py-3.5">اللوحة</th>
                      <th className="text-right font-medium px-4 py-3.5">البيئة</th>
                      <th className="text-right font-medium px-4 py-3.5">الحالة</th>
                      <th className="text-right font-medium px-4 py-3.5">Ping</th>
                      <th className="text-right font-medium px-5 py-3.5">التشغيل</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1E2534]">
                    {bots.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-10 text-center text-xs text-slate-500">لا توجد بوتات مسجلة بعد.</td>
                      </tr>
                    ) : (
                      bots.map((b) => (
                        <tr key={b.id} className="hover:bg-[#171D2A]/50">
                          <td className="px-5 py-3">
                            <button
                              type="button"
                              onClick={() => setSelectedBotId(b.id)}
                              className="font-medium text-white hover:text-blue-400 cursor-pointer"
                            >
                              {b.name}
                            </button>
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-400">{RUNTIME_LABELS[b.runtime]}</td>
                          <td className="px-4 py-3 text-xs">
                            <span className={b.status === 'online' ? 'text-emerald-400' : 'text-slate-400'}>
                              {BOT_STATUS_LABELS[b.status]}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-xs font-mono text-slate-300" dir="ltr">
                            {b.pingMs > 0 ? `${b.pingMs}ms` : '—'}
                          </td>
                          <td className="px-5 py-3 text-xs text-slate-400">{formatUptime(b.uptimeSeconds)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ) : view === 'tickets' && !isCollabOnly ? (
            <SupportTicketsView liveSyncTick={liveTicketsTick} />
          ) : view === 'quotas' ? (
            <div className="space-y-6">
              <div>
                <h1 className="text-2xl font-bold text-white tracking-tight">الاشتراك والفواتير والترقية</h1>
                <p className="text-sm text-slate-400 mt-1">
                  تابع مدة اشتراكك، سدد للشهر القادم، رقِّ باقتك بدفع فرق السعر فقط، أو استعرض فواتيرك.
                </p>
              </div>

              {billingNotice && (
                <div
                  className={`p-3.5 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-3 ${
                    billingNotice.type === 'ok'
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                      : 'bg-red-500/10 border-red-500/30 text-red-300'
                  }`}
                >
                  <span>{billingNotice.text}</span>
                  <div className="flex items-center gap-2">
                    {billingNotice.invoiceUrl && (
                      <a
                        href={billingNotice.invoiceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>فتح الفاتورة</span>
                      </a>
                    )}
                    <button type="button" onClick={() => setBillingNotice(null)} className="cursor-pointer">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <div className="lg:col-span-7 bg-[#11151E] border border-[#1E2534] rounded-xl p-6 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#1E2534]">
                    <div>
                      <p className="text-xs text-slate-400">باقتك الحالية</p>
                      <h2 className="text-xl font-bold text-white mt-0.5">{planName}</h2>
                      {subscription?.lastOrderNumber && (
                        <p className="text-[11px] text-slate-500 mt-1">
                          آخر طلب: <span className="font-mono text-slate-300" dir="ltr">{subscription.lastOrderNumber}</span>
                        </p>
                      )}
                    </div>
                    <div className="text-left">
                      <span
                        className={`text-xs font-semibold ${
                          isAdmin && !subscription
                            ? 'text-blue-400'
                            : remainingDays <= 0
                              ? 'text-red-400'
                              : remainingDays <= 3
                                ? 'text-amber-400'
                                : 'text-emerald-400'
                        }`}
                      >
                        {isAdmin && !subscription
                          ? 'صلاحية كاملة'
                          : !subscription
                            ? 'وصول مشترك (بدون باقة)'
                            : remainingDays <= 0
                              ? 'منتهي'
                              : remainingDays <= 3
                                ? `ينتهي قريباً (${remainingDays} ${remainingDays === 1 ? 'يوم' : 'أيام'})`
                                : `نشط (${remainingDays} يوم متبقٍ)`}
                      </span>
                    </div>
                  </div>

                  <div className="space-y-4">
                    {!subscription && !isAdmin ? (
                      <div className="flex justify-between text-xs">
                        <span className="text-slate-400">البوتات المشتركة معك</span>
                        <span className="font-mono text-white tabular-nums">{bots.length}</span>
                      </div>
                    ) : (
                      <div>
                        <div className="flex justify-between text-xs mb-1.5">
                          <span className="text-slate-400">عدد البوتات المستضافة</span>
                          <span className="font-mono text-white tabular-nums" dir="ltr">{bots.length} / {maxBots}</span>
                        </div>
                        <div className="h-2 rounded-full bg-[#070A0F] overflow-hidden">
                          <div className="h-full bg-blue-600" style={{ width: `${Math.min(100, (bots.length / Math.max(1, maxBots)) * 100)}%` }} />
                        </div>
                      </div>
                    )}
                    <div className="pt-2 flex flex-wrap items-center justify-between gap-3 text-xs border-t border-[#1E2534]">
                      <span className="text-slate-400">النسخ الاحتياطي</span>
                      <span className="text-slate-100 font-medium">
                        {subscription
                          ? plans.find((p) => p.id === subscription.planId)?.backupFrequencyAr || 'أسبوعي'
                          : 'يومي تلقائي'}
                      </span>
                    </div>
                    {subscription && (
                      <div className="pt-3 border-t border-[#1E2534] flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          disabled={billingBusyKey === 'renew'}
                          onClick={() =>
                            void handleBillingCheckout('renew', {
                              planId: subscription.planId,
                              billingCycle: 'monthly',
                              type: 'renew',
                            })
                          }
                          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold text-white cursor-pointer disabled:opacity-50 ${
                            remainingDays <= 3
                              ? 'bg-amber-600 hover:bg-amber-500'
                              : 'bg-[#16A34A] hover:bg-[#15803D]'
                          }`}
                        >
                          <CreditCard className="w-4 h-4" />
                          <span>
                            {billingBusyKey === 'renew'
                              ? 'جاري تجهيز رابط السداد...'
                              : 'سداد وتجديد الشهر القادم'}
                          </span>
                        </button>
                        {(billing?.walletBalanceSar || 0) > 0 && (
                          <button
                            type="button"
                            disabled={billingBusyKey === 'wallet-renew'}
                            onClick={() =>
                              void handlePayWithWallet('wallet-renew', {
                                planId: subscription.planId,
                                billingCycle: 'monthly',
                                type: 'renew',
                              })
                            }
                            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/40 text-blue-200 text-xs font-semibold cursor-pointer disabled:opacity-50"
                          >
                            <Wallet className="w-3.5 h-3.5" />
                            <span>{billingBusyKey === 'wallet-renew' ? 'جاري السداد...' : 'تجديد من المحفظة'}</span>
                          </button>
                        )}
                        {billing?.invoices.find((i) => i.status === 'pending' && i.checkoutUrl)?.checkoutUrl && (
                          <a
                            href={billing.invoices.find((i) => i.status === 'pending' && i.checkoutUrl)!.checkoutUrl!}
                            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            <span>إتمام السداد الآن</span>
                          </a>
                        )}
                        {billing?.invoices[0]?.invoiceUrl && (
                          <a
                            href={billing.invoices[0].invoiceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-[#171E2B] hover:bg-[#1E2738] border border-[#2A3548] text-xs font-medium text-slate-200"
                          >
                            <Receipt className="w-3.5 h-3.5" />
                            <span>آخر فاتورة</span>
                          </a>
                        )}
                      </div>
                    )}
                    {!subscription && !isAdmin && (
                      <div className="pt-3 border-t border-[#1E2534] space-y-2.5">
                        <p className="text-xs text-slate-400">
                          لديك وصول مشترك إلى البوتات المضافة لك فقط. اختر باقة إذا أردت استضافة بوتاتك الخاصة:
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          {plans.map((p) => {
                            const sar = getPlanMonthlySar(p).toFixed(2);
                            const key = `new-${p.id}`;
                            return (
                              <button
                                key={p.id}
                                type="button"
                                disabled={billingBusyKey === key}
                                onClick={() =>
                                  void handleBillingCheckout(key, {
                                    planId: p.id,
                                    billingCycle: 'monthly',
                                    type: 'new',
                                  })
                                }
                                className="p-3 rounded-lg bg-[#0A0D12] hover:bg-[#141A26] border border-[#232D3F] hover:border-blue-500/60 text-right cursor-pointer disabled:opacity-50"
                              >
                                <p className="text-xs font-semibold text-white">{p.nameAr}</p>
                                <p className="text-[11px] text-blue-400 font-mono mt-1">{sar} ر.س / شهر</p>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                <div className="lg:col-span-5 bg-[#11151E] border border-[#1E2534] rounded-xl p-6">
                  <div className="flex items-center gap-2 mb-2">
                    <KeyRound className="w-4 h-4 text-blue-400" />
                    <h2 className="text-sm font-semibold text-white">تمديد أو ترقية بكود تفعيل</h2>
                  </div>
                  <form onSubmit={handleExtendSubmit} className="space-y-3 mt-4">
                    <input
                      type="text"
                      dir="ltr"
                      value={extendCode}
                      onChange={(e) => setExtendCode(e.target.value.toUpperCase())}
                      placeholder="MADAR-PRO-XXXX-XXXX"
                      className="w-full px-3.5 py-2.5 rounded-lg bg-[#070A0F] border border-[#283246] text-xs font-mono text-white focus:outline-none focus:border-blue-500"
                    />
                    {extendNotice && (
                      <p className={`text-xs ${extendNotice.type === 'ok' ? 'text-emerald-400' : 'text-red-400'}`}>
                        {extendNotice.text}
                      </p>
                    )}
                    <button
                      type="submit"
                      disabled={extending}
                      className="w-full py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                    >
                      {extending ? 'جاري التفعيل...' : 'تطبيق الكود'}
                    </button>
                  </form>
                </div>
              </div>

              {/* Prorated Plan Upgrade (pay ONLY the price difference) */}
              {billing && billing.upgradeOptions.length > 0 && (
                <section className="space-y-3">
                  <div>
                    <h2 className="text-base font-bold text-white">تغيير / ترقية الباقة (ادفع فرق السعر فقط)</h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      يتم خصم قيمة الأيام المتبقية من باقتك الحالية تلقائياً وتدفع الفرق فقط.
                    </p>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {billing.upgradeOptions.map((opt) => {
                      const sym = opt.currency === 'SAR' ? 'ر.س' : '$';
                      const key = `upgrade-${opt.planId}`;
                      return (
                        <div
                          key={opt.planId}
                          className="bg-[#11151E] border border-blue-500/30 rounded-xl p-5 flex flex-col justify-between gap-4"
                        >
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <h3 className="text-base font-bold text-white">ترقية إلى باقة {opt.nameAr}</h3>
                              <span className="text-xs font-mono text-slate-400">{opt.maxBots} بوتات</span>
                            </div>
                            <p className="text-xs text-slate-400">
                              السعر الأصلي: <span className="font-mono line-through" dir="ltr">{opt.fullPrice.toFixed(2)} {sym}</span>
                              {' · '}
                              خصم الأيام المتبقية: <span className="font-mono text-emerald-400" dir="ltr">-{opt.creditApplied.toFixed(2)} {sym}</span>
                            </p>
                            <p className="text-lg font-bold text-blue-400 font-mono" dir="ltr">
                              {opt.payAmount.toFixed(2)} {sym}
                              <span className="text-xs font-sans font-normal text-slate-400 mr-1.5">فرق السعر فقط</span>
                            </p>
                          </div>
                          <div className="flex flex-col sm:flex-row gap-2">
                            <button
                              type="button"
                              disabled={billingBusyKey === key}
                              onClick={() =>
                                void handleBillingCheckout(key, {
                                  planId: opt.planId,
                                  billingCycle: 'monthly',
                                  type: 'upgrade',
                                })
                              }
                              className="flex-1 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                            >
                              {billingBusyKey === key ? 'جاري تجهيز رابط الدفع...' : `ترقية الآن ودفع ${opt.payAmount.toFixed(2)} ${sym}`}
                            </button>
                            {(billing?.walletBalanceSar || 0) >= opt.payAmount && opt.currency === 'SAR' && (
                              <button
                                type="button"
                                disabled={billingBusyKey === `wallet-${key}`}
                                onClick={() =>
                                  void handlePayWithWallet(`wallet-${key}`, {
                                    planId: opt.planId,
                                    billingCycle: 'monthly',
                                    type: 'upgrade',
                                  })
                                }
                                className="px-3.5 py-2.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 text-xs font-semibold cursor-pointer disabled:opacity-50"
                              >
                                <Wallet className="w-3.5 h-3.5 inline ml-1" />
                                من المحفظة
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Wallet (SAR) & Referral Program Cards */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <section className="lg:col-span-7 bg-[#11151E] border border-[#1E2534] rounded-xl p-6 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <Wallet className="w-5 h-5 text-emerald-400" />
                      <div>
                        <h2 className="text-sm font-bold text-white">المحفظة المالية (ر.س)</h2>
                        <p className="text-[11px] text-slate-400">اشحن رصيدك وسدد التجديد أو الترقية بضغطة زر.</p>
                      </div>
                    </div>
                    <p className="text-2xl font-bold font-mono text-emerald-400 tabular-nums" dir="ltr">
                      {(billing?.walletBalanceSar || 0).toFixed(2)} SAR
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {[25, 50, 100].map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        disabled={billingBusyKey === `topup-${amt}`}
                        onClick={() => void handleWalletTopup(amt)}
                        className="px-3.5 py-2 rounded-lg bg-[#0A0D12] hover:bg-[#171E2B] border border-[#283246] text-xs font-medium text-slate-200 cursor-pointer disabled:opacity-50"
                      >
                        شحن {amt} ر.س
                      </button>
                    ))}
                    <div className="flex items-center gap-1.5 flex-1 min-w-[160px]">
                      <input
                        type="number"
                        min={5}
                        max={10000}
                        step="1"
                        dir="ltr"
                        value={walletTopupAmount}
                        onChange={(e) => setWalletTopupAmount(e.target.value)}
                        placeholder="50"
                        className="w-24 px-3 py-2 rounded-lg bg-[#0A0D12] border border-[#283246] text-xs font-mono text-white"
                      />
                      <button
                        type="button"
                        disabled={billingBusyKey !== null}
                        onClick={() => void handleWalletTopup(Number(walletTopupAmount))}
                        className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                      >
                        شحن مبلغ مخصص
                      </button>
                    </div>
                  </div>

                  {billing?.walletTransactions && billing.walletTransactions.length > 0 && (
                    <div className="border-t border-[#1E2534] pt-3 space-y-2 max-h-40 overflow-y-auto">
                      {billing.walletTransactions.slice(0, 6).map((tx) => (
                        <div key={tx.id} className="flex items-center justify-between gap-2 text-xs">
                          <span className="text-slate-300 truncate">{tx.noteAr}</span>
                          <span
                            className={`font-mono shrink-0 ${tx.amountSar >= 0 ? 'text-emerald-400' : 'text-red-400'}`}
                            dir="ltr"
                          >
                            {tx.amountSar >= 0 ? '+' : ''}
                            {tx.amountSar.toFixed(2)} ر.س
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <section className="lg:col-span-5 bg-[#11151E] border border-[#1E2534] rounded-xl p-6 space-y-4">
                  <div className="flex items-center gap-2">
                    <Gift className="w-5 h-5 text-blue-400" />
                    <div>
                      <h2 className="text-sm font-bold text-white">برنامج الإحالات والعمولات</h2>
                      <p className="text-[11px] text-slate-400">
                        شارك رابطك واكسب{' '}
                        <span className="text-blue-300 font-semibold">{billing?.referralStats?.rewardPercent ?? 10}%</span>{' '}
                        رصيد محفظة عن كل اشتراك مدفوع.
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3 text-center">
                    <div className="p-3 rounded-lg bg-[#0A0D12] border border-[#1E2534]">
                      <p className="text-[11px] text-slate-400">العملاء المُحالين</p>
                      <p className="text-lg font-bold text-white font-mono mt-0.5">
                        {billing?.referralStats?.referredCount ?? 0}
                      </p>
                    </div>
                    <div className="p-3 rounded-lg bg-[#0A0D12] border border-[#1E2534]">
                      <p className="text-[11px] text-slate-400">الأرباح المكتسبة</p>
                      <p className="text-lg font-bold text-emerald-400 font-mono mt-0.5" dir="ltr">
                        {(billing?.referralStats?.earnedSar ?? 0).toFixed(2)} ر.س
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      dir="ltr"
                      value={billing?.referralStats?.inviteLink || `${window.location.origin}/?ref=${billing?.referralCode || '...'}`}
                      className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#0A0D12] border border-[#283246] text-[11px] font-mono text-slate-200"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const url = billing?.referralStats?.inviteLink || '';
                        if (!url) return;
                        void navigator.clipboard.writeText(url).then(() => {
                          setRefCopied(true);
                          setTimeout(() => setRefCopied(false), 1800);
                        });
                      }}
                      className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium shrink-0 cursor-pointer"
                    >
                      {refCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{refCopied ? 'تم النسخ' : 'نسخ'}</span>
                    </button>
                  </div>
                </section>
              </div>

              {/* Invoices & Order History */}
              <section className="bg-[#11151E] border border-[#1E2534] rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-[#1E2534] flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-white">سجل الطلبات والفواتير ({billing?.invoices.length || 0})</h2>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs min-w-[600px]">
                    <thead className="border-b border-[#1E2534] text-slate-400">
                      <tr>
                        <th className="text-right font-medium px-5 py-3">رقم الطلب</th>
                        <th className="text-right font-medium px-4 py-3">النوع</th>
                        <th className="text-right font-medium px-4 py-3">الباقة</th>
                        <th className="text-right font-medium px-4 py-3">المبلغ</th>
                        <th className="text-right font-medium px-4 py-3">الحالة</th>
                        <th className="text-right font-medium px-5 py-3">الفاتورة</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1E2534]">
                      {!billing || billing.invoices.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-8 text-center text-slate-500">لا توجد فواتير مسجلة بعد.</td>
                        </tr>
                      ) : (
                        billing.invoices.map((inv) => {
                          const sym = inv.currency === 'SAR' ? 'ر.س' : '$';
                          return (
                            <tr key={inv.id}>
                              <td className="px-5 py-3 font-mono text-slate-200" dir="ltr">{inv.orderNumber}</td>
                              <td className="px-4 py-3 text-slate-300">
                                {inv.type === 'wallet_topup'
                                  ? 'شحن محفظة'
                                  : inv.type === 'upgrade'
                                    ? 'ترقية باقة'
                                    : inv.type === 'renew'
                                      ? 'تجديد'
                                      : 'اشتراك جديد'}
                              </td>
                              <td className="px-4 py-3 text-white font-medium">
                                {plans.find((p) => p.id === inv.planId)?.nameAr || inv.planId}
                              </td>
                              <td className="px-4 py-3 font-mono text-slate-200" dir="ltr">
                                {inv.displayAmount.toFixed(2)} {sym}
                              </td>
                              <td className="px-4 py-3">
                                <span
                                  className={
                                    inv.status === 'paid'
                                      ? 'text-emerald-400 font-medium'
                                      : inv.status === 'failed'
                                        ? 'text-red-400'
                                        : 'text-amber-400'
                                  }
                                >
                                  {inv.status === 'paid' ? 'مدفوعة' : inv.status === 'failed' ? 'فشل' : 'بانتظار السداد'}
                                </span>
                              </td>
                              <td className="px-5 py-3">
                                <div className="flex items-center gap-2">
                                  <a
                                    href={inv.invoiceUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-blue-400 hover:text-blue-300 inline-flex items-center gap-1"
                                  >
                                    <ExternalLink className="w-3 h-3" />
                                    <span>عرض</span>
                                  </a>
                                  {inv.status === 'pending' && (
                                    <button
                                      type="button"
                                      disabled={billingBusyKey === `verify-${inv.id}`}
                                      onClick={async () => {
                                        setBillingNotice(null);
                                        setBillingBusyKey(`verify-${inv.id}`);
                                        try {
                                          const r = await verifyMyInvoiceApi(inv.id);
                                          await reloadBilling();
                                          await onRefreshAuth();
                                          setBillingNotice(
                                            r.paid
                                              ? {
                                                  type: 'ok',
                                                  text: `تم تأكيد السداد للطلب ${inv.orderNumber} وإضافة الرصيد/تفعيل الباقة فوراً!`,
                                                }
                                              : {
                                                  type: 'err',
                                                  text: `لم يصل تأكيد الدفع من متجر Zero للطلب ${inv.orderNumber} بعد. إذا تم الدفع بالفعل تواصل مع الإدارة لتأكيده فوراً.`,
                                                },
                                          );
                                        } catch (err) {
                                          setBillingNotice({
                                            type: 'err',
                                            text: err instanceof Error ? err.message : 'تعذر التحقق من حالة الدفع.',
                                          });
                                        } finally {
                                          setBillingBusyKey(null);
                                        }
                                      }}
                                      className="text-amber-300 hover:text-amber-200 font-medium cursor-pointer disabled:opacity-50"
                                    >
                                      {billingBusyKey === `verify-${inv.id}` ? 'جاري التحقق...' : 'تحقق من الدفع'}
                                    </button>
                                  )}
                                  {inv.status === 'pending' && inv.checkoutUrl && (
                                    <a
                                      href={inv.checkoutUrl}
                                      className="text-emerald-400 hover:text-emerald-300 font-medium"
                                    >
                                      سداد الآن
                                    </a>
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
            </div>
          ) : (
            /* ================= MAIN HUB VIEW: لوحات البوتات المستضافة (Matches Screenshot 2) ================= */
            <div className="space-y-6">
              <div>
                <h1 className="text-2xl lg:text-[28px] font-bold text-white tracking-tight">
                  لوحات البوتات المستضافة
                </h1>
                <p className="text-xs sm:text-sm text-slate-400 mt-1.5">
                  <span className="font-mono tabular-nums">{bots.length}</span> إجمالي ·{' '}
                  <span className="font-mono tabular-nums text-emerald-400">{onlineCount}</span> يعمل · Node.js و Python
                </p>
              </div>

              {hubNotice && (
                <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/25 text-xs text-red-300 flex items-center justify-between gap-2">
                  <span>{hubNotice}</span>
                  <button type="button" onClick={() => setHubNotice(null)} className="cursor-pointer">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {hubOkNotice && (
                <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-300 flex items-center justify-between gap-2">
                  <span>{hubOkNotice}</span>
                  <button type="button" onClick={() => setHubOkNotice(null)} className="cursor-pointer">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Action & Filter Toolbar matching Screenshot 2 */}
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={bulkBusy || bots.length === 0}
                  onClick={() => handleBulkPower('online')}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#16A34A] hover:bg-[#15803D] disabled:opacity-45 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>تشغيل الكل</span>
                </button>
                <button
                  type="button"
                  disabled={bulkBusy || onlineCount === 0}
                  onClick={() => handleBulkPower('offline')}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#11151E] hover:bg-[#182032] border border-[#232C3E] disabled:opacity-45 text-slate-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Square className="w-3 h-3" />
                  <span>إيقاف الكل</span>
                </button>

                <div className="relative flex-1 min-w-[200px] max-w-sm">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="ابحث باسم اللوحة أو الملف..."
                    className="w-full pr-9 pl-3 py-2 rounded-lg bg-[#11151E] border border-[#1E2534] text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div className="flex items-center gap-1 p-1 bg-[#11151E] border border-[#1E2534] rounded-lg overflow-x-auto">
                  {(
                    [
                      { id: 'all', label: 'الكل' },
                      { id: 'online', label: 'يعمل' },
                      { id: 'offline', label: 'متوقف' },
                      { id: 'error', label: 'أعطال' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setStatusFilter(f.id)}
                      className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        statusFilter === f.id
                          ? 'bg-[#1F2739] text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Panels List or Sleek Empty State Card */}
              {filteredBots.length === 0 ? (
                <div className="bg-[#0E121A] border border-[#1E2534] rounded-xl py-16 px-6 text-center">
                  <Server className="w-10 h-10 text-slate-500 mx-auto mb-3" />
                  <h2 className="text-base font-bold text-white mb-2">
                    {bots.length === 0 ? 'لا توجد لوحات بوتات بعد' : 'لا توجد لوحات مطابقة للبحث'}
                  </h2>
                  <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed mb-6">
                    ارفع ملفات بوتك (Node.js أو Python)، أضف التوكن في ملف <span className="font-mono text-slate-200">.env</span>، عدّل الأكواد مباشرة في المحرر، وشغّل البوت مع سجل كونسول فوري.
                  </p>
                  {bots.length === 0 && (
                    <div className="flex flex-wrap items-center justify-center gap-3">
                      <button
                        type="button"
                        onClick={() => setCreateOpen(true)}
                        className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                        <span>إنشاء لوحة بوت جديدة</span>
                      </button>
                      {canUseTemplates && (
                        <button
                          type="button"
                          onClick={() => setView('templates')}
                          className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-[#151B28] border border-[#253046] text-slate-200 text-xs font-medium cursor-pointer"
                        >
                          <Store className="w-3.5 h-3.5" />
                          <span>استعراض القوالب الجاهزة</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                  {filteredBots.map((bot) => (
                    <div
                      key={bot.id}
                      className="bg-[#11151E] border border-[#1E2534] hover:border-blue-500/40 rounded-xl p-5 flex flex-col justify-between gap-4 transition-colors"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <button
                              type="button"
                              onClick={() => setSelectedBotId(bot.id)}
                              className="text-base font-bold text-white hover:text-blue-400 truncate block cursor-pointer"
                            >
                              {bot.name}
                            </button>
                            <p className="text-xs text-slate-400 mt-1 line-clamp-1">
                              {bot.isShared
                                ? `مشترك معك · المالك: ${bot.ownerDisplayName || bot.ownerId}`
                                : bot.description || 'لوحة بوت ديسكورد مستضافة'}
                            </p>
                          </div>
                          <span
                            className={`text-xs font-medium whitespace-nowrap shrink-0 ${
                              bot.status === 'online'
                                ? 'text-emerald-400'
                                : bot.status === 'error'
                                  ? 'text-red-400'
                                  : 'text-slate-400'
                            }`}
                          >
                            {bot.status === 'online' ? 'يعمل الآن' : BOT_STATUS_LABELS[bot.status]}
                          </span>
                        </div>
                        <div className="mt-4 flex items-center gap-2 text-xs text-slate-500 font-mono" dir="ltr">
                          <span>{bot.runtime === 'python312' ? 'Python' : bot.runtime === 'bun1' ? 'Bun' : 'Node.js'}</span>
                          <span>·</span>
                          <span>{bot.pingMs > 0 ? `${bot.pingMs}ms` : 'offline'}</span>
                        </div>
                      </div>

                      <div className="pt-3 border-t border-[#1E2534] flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => setSelectedBotId(bot.id)}
                          className="text-xs font-medium text-blue-400 hover:text-blue-300 cursor-pointer"
                        >
                          فتح مدير الملفات والكونسول
                        </button>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {(!bot.isShared || isAdmin) && (
                            <button
                              type="button"
                              title="نقل ملكية البوت"
                              aria-label={`نقل ملكية ${bot.name}`}
                              onClick={() => {
                                setTransferTargetBot(bot);
                                setTransferDiscordId('');
                                setTransferErr(null);
                              }}
                              className="p-1.5 rounded-lg border border-amber-500/35 text-amber-300 hover:bg-amber-500/15 cursor-pointer"
                            >
                              <ArrowLeftRight className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {bot.status === 'online' ? (
                            <button
                              type="button"
                              aria-label={`إيقاف ${bot.name}`}
                              onClick={async () => {
                                const res = await updateBotPowerApi(
                                  bot.id,
                                  'offline',
                                  '[STOPPED] تم الإيقاف من مركز اللوحات.',
                                );
                                setBots((prev) => prev.map((b) => (b.id === res.bot.id ? res.bot : b)));
                              }}
                              className="p-1.5 rounded-lg border border-red-500/35 text-red-300 hover:bg-red-500/15 cursor-pointer"
                            >
                              <Square className="w-3 h-3" />
                            </button>
                          ) : (
                            <button
                              type="button"
                              aria-label={`تشغيل ${bot.name}`}
                              onClick={async () => {
                                const res = await updateBotPowerApi(
                                  bot.id,
                                  'online',
                                  `[STARTED] ${bot.startCommand}`,
                                );
                                setBots((prev) => prev.map((b) => (b.id === res.bot.id ? res.bot : b)));
                              }}
                              className="p-1.5 rounded-lg border border-emerald-500/35 text-emerald-400 hover:bg-emerald-500/15 cursor-pointer"
                            >
                              <Play className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      <CreateBotModal
        isOpen={createOpen}
        onClose={() => setCreateOpen(false)}
        subscription={subscription}
        isAdmin={isAdmin}
        currentBotCount={bots.length}
        usedRamMb={usedRamMb}
        onCreate={handleCreateBot}
      />
      <QuickStartGuideModal open={guideOpen} onClose={closeGuideModal} />
      <PublicStatusModal open={statusModalOpen} onClose={() => setStatusModalOpen(false)} />

      {/* Quick Bot Ownership Transfer Modal */}
      {transferTargetBot && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const clean = transferDiscordId.trim();
              if (!isValidDiscordSnowflake(clean)) {
                setTransferErr('يرجى إدخال آيدي ديسكورد صحيح (17 إلى 20 رقماً).');
                return;
              }
              setTransferBusy(true);
              setTransferErr(null);
              try {
                await transferBotOwnershipApi(transferTargetBot.id, clean);
                const movedName = transferTargetBot.name;
                const movedId = transferTargetBot.id;
                setBots((prev) => prev.filter((b) => b.id !== movedId));
                if (selectedBotId === movedId) setSelectedBotId(null);
                setTransferTargetBot(null);
                setTransferDiscordId('');
                setHubNotice(null);
                setHubOkNotice(`تم نقل ملكية البوت "${movedName}" إلى الآيدي ${clean} فوراً واختفى من حسابك.`);
              } catch (err) {
                setTransferErr(err instanceof Error ? err.message : 'تعذر نقل ملكية البوت.');
              } finally {
                setTransferBusy(false);
              }
            }}
            className="bg-[#11151E] border border-[#1E2534] rounded-xl w-full max-w-md p-6 space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-white flex items-center gap-2">
                  <ArrowLeftRight className="w-4 h-4 text-amber-400" />
                  <span>نقل ملكية البوت</span>
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  البوت: <span className="text-white font-medium">{transferTargetBot.name}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTransferTargetBot(null)}
                className="p-1 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-amber-200/90 bg-amber-500/10 border border-amber-500/25 rounded-lg p-3 leading-relaxed">
              بمجرد التأكيد سيظهر البوت مباشرة لدى صاحب الآيدي المستلم ويختفي فوراً من قائمة بوتاتك.
            </p>

            <div>
              <label className="block text-xs text-slate-300 mb-1.5">Discord ID المستلم</label>
              <input
                type="text"
                dir="ltr"
                autoFocus
                value={transferDiscordId}
                onChange={(e) => setTransferDiscordId(e.target.value.replace(/[^\d]/g, '').slice(0, 20))}
                placeholder="985585138463289344"
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#070A0F] border border-[#283246] text-sm font-mono text-white focus:outline-none focus:border-amber-500"
              />
            </div>

            {transferErr && <p className="text-xs text-red-400">{transferErr}</p>}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setTransferTargetBot(null)}
                className="px-4 py-2 rounded-lg border border-[#283246] text-slate-300 text-xs cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={transferBusy}
                className="px-5 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
              >
                {transferBusy ? 'جاري النقل...' : 'تأكيد النقل الآن'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
