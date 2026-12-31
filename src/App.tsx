import { useCallback, useEffect, useRef, useState } from 'react';
import { Ban, LogOut } from 'lucide-react';
import type { AuthMeResponse, PlanId, PlanSpec } from './types/hosting';
import { isSubscriptionActive, PLAN_LIST } from './utils/hostingLogic';
import {
  acceptCollabInviteApi,
  captureReferralCodeApi,
  fetchAuthMe,
  fetchDiscordAuthUrl,
  fetchPublicPlans,
  logoutDiscord,
} from './services/apiClient';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LandingPage } from './components/LandingPage';
import { SubscriptionGate } from './components/SubscriptionGate';
import { DashboardShell } from './components/DashboardShell';
import { PublicStatusModal } from './components/PublicStatusModal';

function AppContent() {
  const [authMe, setAuthMe] = useState<AuthMeResponse | null>(null);
  const [plans, setPlans] = useState<PlanSpec[]>(PLAN_LIST);
  const [authReady, setAuthReady] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [showApp, setShowApp] = useState(false);
  const [preferredPlanId, setPreferredPlanId] = useState<PlanId>('pro');

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const refreshPlans = useCallback(async () => {
    try {
      const res = await fetchPublicPlans();
      if (Array.isArray(res.plans) && res.plans.length > 0) {
        setPlans(res.plans);
      }
    } catch {
      // keep existing fallback list
    }
  }, []);

  const refreshAuth = useCallback(async (enterIfAuthed = false) => {
    try {
      const me = await fetchAuthMe();
      setAuthMe(me);
      if (me.authenticated && enterIfAuthed) {
        setShowApp(true);
      }
      if (!me.authenticated) {
        setShowApp(false);
      }
    } catch {
      setAuthMe(null);
    } finally {
      setAuthReady(true);
    }
  }, []);

  const [billingBanner, setBillingBanner] = useState<{ type: 'ok' | 'warn' | 'err'; text: string } | null>(null);
  const [statusModalOpen, setStatusModalOpen] = useState(false);

  // Real-time SSE sync counters pushed from GET /api/events
  const [liveBotsTick, setLiveBotsTick] = useState(0);
  const [liveBillingTick, setLiveBillingTick] = useState(0);
  const [liveAdminTick, setLiveAdminTick] = useState(0);
  const [liveTicketsTick, setLiveTicketsTick] = useState(0);
  const [autoOpenAdminTick, setAutoOpenAdminTick] = useState(0);

  const refreshAuthSilent = useCallback(async (reason?: string) => {
    try {
      const me = await fetchAuthMe();
      setAuthMe(me);
      if (!me.authenticated) {
        setShowApp(false);
        return;
      }
      if (reason === 'staff_added') {
        setShowApp(true);
        setAutoOpenAdminTick((n) => n + 1);
      }
    } catch {
      // Keep existing UI state during brief network blips
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const refParam = params.get('ref')?.trim();
    if (refParam && /^[A-Z0-9-]{4,32}$/i.test(refParam)) {
      try {
        window.localStorage.setItem('q1_pending_ref', refParam.toUpperCase());
      } catch {
        // ignore storage errors
      }
    }
    const inviteParam = params.get('invite')?.trim();
    if (inviteParam && /^[A-Za-z0-9_-]{12,128}$/.test(inviteParam)) {
      try {
        window.localStorage.setItem('q1_pending_invite', inviteParam);
      } catch {
        // ignore storage errors
      }
    }

    const billingStatus = params.get('billing');
    const order = params.get('order') || '';
    if (billingStatus === 'paid') {
      setBillingBanner({
        type: 'ok',
        text: `تم تأكيد الدفع وتفعيل اشتراكك بنجاح${order ? ` (رقم الطلب: ${order})` : ''}.`,
      });
      void refreshAuth(true);
      window.history.replaceState({}, '', window.location.pathname);
    } else if (billingStatus === 'pending') {
      setBillingBanner({
        type: 'warn',
        text: `طلبك قيد تأكيد الدفع${order ? ` (رقم الطلب: ${order})` : ''}. سيتم التفعيل فور تأكيد البوابة.`,
      });
      void refreshAuth(true);
      window.history.replaceState({}, '', window.location.pathname);
    } else if (billingStatus === 'cancelled') {
      setBillingBanner({
        type: 'warn',
        text: `تم إلغاء عملية الدفع${order ? ` للطلب ${order}` : ''}. يمكنك المحاولة مجدداً بأي وقت.`,
      });
      window.history.replaceState({}, '', window.location.pathname);
    } else {
      if (refParam || inviteParam) {
        window.history.replaceState({}, '', window.location.pathname);
      }
      void refreshAuth(Boolean(inviteParam));
    }
    void refreshPlans();
  }, [refreshAuth, refreshPlans]);

  // Apply pending referral code or developer invite token once authenticated
  useEffect(() => {
    if (!authMe?.authenticated || !authMe.user || authMe.isBanned) return;
    let pendingRef: string | null = null;
    let pendingInvite: string | null = null;
    try {
      pendingRef = window.localStorage.getItem('q1_pending_ref');
      pendingInvite = window.localStorage.getItem('q1_pending_invite');
    } catch {
      return;
    }

    if (pendingRef) {
      try {
        window.localStorage.removeItem('q1_pending_ref');
      } catch {
        // ignore
      }
      void captureReferralCodeApi(pendingRef).catch(() => {});
    }

    if (pendingInvite) {
      try {
        window.localStorage.removeItem('q1_pending_invite');
      } catch {
        // ignore
      }
      void acceptCollabInviteApi(pendingInvite)
        .then(async (res) => {
          setBillingBanner({
            type: 'ok',
            text: `تم قبول دعوة المطور بنجاح للبوت "${res.botName}". جاري فتح اللوحة...`,
          });
          setShowApp(true);
          await refreshAuth(true);
        })
        .catch((err) => {
          setBillingBanner({
            type: 'err',
            text: err instanceof Error ? err.message : 'رابط الدعوة غير صالح أو منتهي الصلاحية.',
          });
        });
    }
  }, [authMe?.authenticated, authMe?.user?.discordId, authMe?.isBanned, refreshAuth]);

  // Real-time server push stream (SSE) — updates staff role, subscription status,
  // bans, SAR plan prices, wallet balance, bots, admin tables, and tickets live.
  useEffect(() => {
    if (!authReady || typeof EventSource === 'undefined') return;
    let source: EventSource | null = null;
    try {
      source = new EventSource('/api/events', { withCredentials: true });
    } catch {
      return;
    }

    const onPlansUpdated = (ev: Event) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as { plans?: PlanSpec[] };
        if (Array.isArray(parsed.plans) && parsed.plans.length > 0) {
          setPlans(parsed.plans);
          return;
        }
      } catch {
        // fallback to API fetch
      }
      void refreshPlans();
    };

    const onSessionUpdated = (ev: Event) => {
      let reason = '';
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as { reason?: string };
        reason = typeof parsed.reason === 'string' ? parsed.reason : '';
      } catch {
        // ignore parse error
      }
      void refreshAuthSilent(reason);
    };

    const onBotsUpdated = () => setLiveBotsTick((n) => n + 1);
    const onBillingUpdated = () => setLiveBillingTick((n) => n + 1);
    const onAdminUpdated = () => setLiveAdminTick((n) => n + 1);
    const onTicketsUpdated = () => setLiveTicketsTick((n) => n + 1);

    source.addEventListener('plans:updated', onPlansUpdated);
    source.addEventListener('session:updated', onSessionUpdated);
    source.addEventListener('bots:updated', onBotsUpdated);
    source.addEventListener('billing:updated', onBillingUpdated);
    source.addEventListener('admin:updated', onAdminUpdated);
    source.addEventListener('tickets:updated', onTicketsUpdated);

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void refreshAuthSilent();
        void refreshPlans();
        setLiveBotsTick((n) => n + 1);
        setLiveBillingTick((n) => n + 1);
        setLiveAdminTick((n) => n + 1);
        setLiveTicketsTick((n) => n + 1);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (source) {
        source.close();
      }
    };
  }, [authReady, authMe?.user?.discordId, refreshAuthSilent, refreshPlans]);

  // Listen for Discord OAuth popup completion with strict same-origin + popup source check
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!popupRef.current || event.source !== popupRef.current) return;

      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPolling();
        popupRef.current = null;
        setSigningIn(false);
        setAuthError(null);
        void refreshAuth(true);
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPolling();
        popupRef.current = null;
        setSigningIn(false);
        setAuthError(
          typeof event.data.error === 'string'
            ? event.data.error
            : 'تعذر إكمال تسجيل الدخول عبر ديسكورد.',
        );
      }
    };
    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPolling();
    };
  }, [refreshAuth, stopPolling]);

  const handleSignIn = async () => {
    setAuthError(null);
    setSigningIn(true);
    try {
      const { url } = await fetchDiscordAuthUrl();
      const popup = window.open(url, 'discord_oauth_popup', 'width=540,height=720');
      if (!popup) {
        setSigningIn(false);
        setAuthError('يرجى السماح بالنوافذ المنبثقة (Popups) لإكمال تسجيل الدخول عبر ديسكورد.');
        return;
      }
      popupRef.current = popup;
      stopPolling();
      pollTimerRef.current = window.setInterval(() => {
        if (!popup.closed) return;
        stopPolling();
        popupRef.current = null;
        setSigningIn(false);
        void refreshAuth(true);
      }, 500);
    } catch (err) {
      setSigningIn(false);
      setAuthError(err instanceof Error ? err.message : 'تعذر بدء تسجيل الدخول عبر ديسكورد.');
    }
  };

  const handleSignOut = async () => {
    try {
      await logoutDiscord();
    } catch {
      // ignore network errors on logout
    }
    setShowApp(false);
    await refreshAuth(false);
  };

  const handleSelectPlanIntent = (planId: PlanId) => {
    setPreferredPlanId(planId);
    if (authMe?.authenticated && authMe.user) {
      setShowApp(true);
    } else {
      void handleSignIn();
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#0A0D12] text-slate-300 flex items-center justify-center">
        <div className="text-center space-y-3">
          <div className="w-8 h-8 border-2 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="text-sm text-slate-400">جاري التحقق من الجلسة...</p>
        </div>
      </div>
    );
  }

  const user = authMe?.authenticated ? authMe.user : null;

  // Banned users are strictly locked out
  if (user && authMe?.isBanned) {
    return (
      <div className="min-h-screen bg-[#0A0D12] text-slate-100 flex items-center justify-center p-5">
        <div className="max-w-md w-full bg-[#11161F] border border-red-500/35 rounded-xl p-7 text-center space-y-4">
          <div className="w-12 h-12 rounded-xl bg-red-500/10 border border-red-500/30 text-red-400 flex items-center justify-center mx-auto">
            <Ban className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-bold text-white">تم حظر هذا الحساب</h1>
          <p className="text-sm text-slate-300 leading-relaxed">
            تم منع حساب ديسكورد الخاص بك (<span className="font-mono" dir="ltr">@{user.username}</span>) من الوصول إلى <span dir="ltr" className="font-semibold">Q1 Host</span> وإيقاف جميع البوتات المرتبطة به.
          </p>
          {authMe.banReason && (
            <div className="p-3 rounded-lg bg-[#0A0D12] border border-[#1F2735] text-xs text-red-300">
              السبب: {authMe.banReason}
            </div>
          )}
          <div className="text-xs font-mono text-slate-500" dir="ltr">
            ID: {user.discordId}
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#171E2B] hover:bg-[#1E2738] border border-[#2A3548] text-xs font-medium text-white cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span>تسجيل الخروج</span>
          </button>
        </div>
      </div>
    );
  }

  if (!user || !showApp) {
    return (
      <>
        {billingBanner && (
          <div
            className={`fixed bottom-4 left-4 right-4 sm:right-auto sm:max-w-md z-50 px-4 py-3 rounded-xl border text-xs font-medium shadow-2xl flex items-center justify-between gap-3 ${
              billingBanner.type === 'ok'
                ? 'bg-[#0F1B1A] border-emerald-500/40 text-emerald-300'
                : billingBanner.type === 'err'
                  ? 'bg-[#261215] border-red-500/40 text-red-300'
                  : 'bg-[#1F1A10] border-amber-500/40 text-amber-200'
            }`}
          >
            <span>{billingBanner.text}</span>
            <button
              type="button"
              onClick={() => setBillingBanner(null)}
              className="text-slate-400 hover:text-white cursor-pointer"
            >
              ✕
            </button>
          </div>
        )}
        <LandingPage
          user={user}
          plans={plans}
          authLoading={!authReady}
          signingIn={signingIn}
          authError={authError}
          onSignIn={handleSignIn}
          onEnterApp={() => setShowApp(true)}
          onSelectPlanIntent={handleSelectPlanIntent}
          onOpenStatus={() => setStatusModalOpen(true)}
        />
        <PublicStatusModal open={statusModalOpen} onClose={() => setStatusModalOpen(false)} />
      </>
    );
  }

  const isAdmin = Boolean(authMe?.isOwner || authMe?.isAdmin);
  const isOwner = Boolean(authMe?.isOwner);
  const subscription = authMe?.subscription || null;
  const hasAccess = isAdmin || isSubscriptionActive(subscription) || Boolean(authMe?.hasSharedBots);

  if (!hasAccess) {
    return (
      <SubscriptionGate
        user={user}
        plans={plans}
        subscription={subscription}
        requests={authMe?.requests || []}
        preferredPlanId={preferredPlanId}
        onRefresh={() => refreshAuth(true)}
        onSignOut={handleSignOut}
      />
    );
  }

  return (
    <>
      {billingBanner && (
        <div
          className={`fixed bottom-4 left-4 right-4 sm:right-auto sm:max-w-md z-50 px-4 py-3 rounded-xl border text-xs font-medium shadow-2xl flex items-center justify-between gap-3 ${
            billingBanner.type === 'ok'
              ? 'bg-[#0F1B1A] border-emerald-500/40 text-emerald-300'
              : 'bg-[#1F1A10] border-amber-500/40 text-amber-200'
          }`}
        >
          <span>{billingBanner.text}</span>
          <button
            type="button"
            onClick={() => setBillingBanner(null)}
            className="text-slate-400 hover:text-white cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}
      <DashboardShell
        user={user}
        plans={plans}
        onPlansChanged={setPlans}
        subscription={subscription}
        isOwner={isOwner}
        isAdmin={isAdmin}
        liveBotsTick={liveBotsTick}
        liveBillingTick={liveBillingTick}
        liveAdminTick={liveAdminTick}
        liveTicketsTick={liveTicketsTick}
        autoOpenAdminTick={autoOpenAdminTick}
        onRefreshAuth={() => refreshAuth(true)}
        onSignOut={handleSignOut}
        onBackHome={() => {
          setShowApp(false);
          void refreshPlans();
        }}
      />
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppContent />
    </ErrorBoundary>
  );
}
