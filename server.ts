import crypto from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import { createServer as createViteServer } from 'vite';
import type {
  AdminBotGuildsInfo,
  AdminBotInspectResponse,
  AdminBotWithOwner,
  AdminOverviewResponse,
  AdminUserSummary,
  AiChatAttachment,
  AiChatMessage,
  AuthMeResponse,
  BillingCycle,
  BillingInvoiceDoc,
  BillingStatusResponse,
  BotCollaboratorDoc,
  BotCollaboratorPermissions,
  BotEnvVarDoc,
  BotFileDoc,
  BotGuildSummary,
  BotLogDoc,
  BotRuntime,
  BotStatus,
  BotTemplate,
  DiscordBotDoc,
  DiscordUserProfile,
  FileLanguage,
  LogLevel,
  PendingBotAction,
  PlanId,
  RequestType,
  SubscriptionDoc,
} from './src/types/hosting.ts';
import { chatWithBotEngineer, diagnoseBotIssue } from './server/geminiHelper.ts';
import {
  getSafeDetectedTokens,
  resolvePrimaryBotToken,
} from './server/tokenScanner.ts';
import {
  deleteBotWorkDir,
  getBotProcessInfo,
  getBotWorkDir,
  isSafeBotShellCommand,
  isSafeStartCommand,
  runApprovedBotAction,
  runApprovedShellCommand,
  startBotProcess,
  stopAllBotProcesses,
  stopBotProcess,
} from './server/botProcessManager.ts';
import {
  canRemoveStaff,
  formatDiscordAvatarUrl,
  formatDiscordBannerUrl,
  getDiscordAccountCreatedAtMs,
  hasActiveSubRecord,
  isBannedUser,
  isOwnerDiscordId,
  isStaffOrOwner,
  isValidDiscordSnowflake,
  maskSecretValue,
  OWNER_DISCORD_ID,
} from './src/utils/accessControl.ts';
import {
  appendTrackedHash,
  DEVICE_COOKIE_MAX_AGE_MS,
  DEVICE_COOKIE_NAME,
  findActiveDeviceOrIpBan,
  generateDeviceId,
  hashBanIdentifier,
  isValidDeviceId,
  normalizeClientIp,
  renderDeviceBannedHtml,
} from './server/deviceBan.ts';
import {
  convertUsdToBillingAmount,
  createInvoiceAccessToken,
  createProviderCheckout,
  getConfiguredPaymentProvider,
  getPaymentCurrency,
  renderInvoiceHtml,
  verifyInvoiceAccessToken,
  verifyProviderInvoicePaid,
  verifySimpleSecretToken,
  verifyStripeWebhookSignature,
} from './server/paymentGateway.ts';
import {
  isDiscordDmConfigured,
  sendExpiryReminderDm,
  sendSubscriptionActivatedDm,
  sendSubscriptionExpiredDm,
} from './server/discordDm.ts';
import {
  calculateUpgradeDiff,
  canCreateBot,
  detectLanguageFromPath,
  generateActivationCode,
  generateOrderNumber,
  getCyclePrice,
  getDefaultStartCommand,
  getDurationDaysForCycle,
  getPlanTierRank,
  getRemainingDays,
  getStarterFiles,
  getTimestampMillis,
  isSubscriptionActive,
  normalizeActivationCode,
  PLAN_CATALOG,
  sanitizeIdSegment,
  validateBotName,
  validateEnvKey,
  validateFilePath,
} from './src/utils/hostingLogic.ts';
import {
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  consumeOAuthState,
  createOAuthState,
  createSession,
  deleteSession,
  exportSessions,
  getAppUrl,
  getRedirectUri,
  getSession,
  hydrateSessions,
  isAllowedRequestOrigin,
  isHttpsAppUrl,
  renderOAuthCallbackHtml,
  revokeUserSessions,
} from './server/oauthHelpers.ts';
import { loadDb, persistDb, type ServerDatabase } from './server/store.ts';

dotenv.config();

const DISCORD_AUTHORIZE_URL = 'https://discord.com/oauth2/authorize';
const DISCORD_TOKEN_URL = 'https://discord.com/api/v10/oauth2/token';
const DISCORD_ME_URL = 'https://discord.com/api/v10/users/@me';
const DISCORD_SCOPE = 'identify email';

const app = express();
// CRITICAL: AI Studio proxy terminates TLS and forwards X-Forwarded-Proto: https.
app.set('trust proxy', 1);
const defaultJsonParser = express.json({ limit: '1mb' });
const aiChatJsonParser = express.json({ limit: '12mb' });
const webhookJsonParser = express.json({
  limit: '1mb',
  verify: (req, _res, buf) => {
    (req as Request & { rawBody?: Buffer }).rawBody = buf;
  },
});
app.use((req, res, next) => {
  if (req.method === 'POST' && /^\/api\/bots\/[^/]+\/ai-chat$/.test(req.path)) {
    return aiChatJsonParser(req, res, next);
  }
  if (req.method === 'POST' && req.path === '/api/payments/webhook') {
    return webhookJsonParser(req, res, next);
  }
  return defaultJsonParser(req, res, next);
});
app.use(cookieParser());

const db = loadDb();
if (!db.userDevices) db.userDevices = {};
if (!db.invoices) db.invoices = {};
hydrateSessions(db.sessions);

function getRequestDeviceContext(req: Request): { deviceId: string; deviceHash: string; ipHash: string; isNewCookie: boolean } {
  const rawCookie = req.cookies?.[DEVICE_COOKIE_NAME] as unknown;
  let deviceId = isValidDeviceId(rawCookie) ? rawCookie : '';
  let isNewCookie = false;
  if (!deviceId) {
    deviceId = generateDeviceId();
    isNewCookie = true;
  }
  const normalizedIp = normalizeClientIp(req.ip);
  return {
    deviceId,
    deviceHash: hashBanIdentifier('device', deviceId),
    ipHash: normalizedIp ? hashBanIdentifier('ip', normalizedIp) : '',
    isNewCookie,
  };
}

function recordUserDevice(discordId: string, deviceHash: string, ipHash: string): boolean {
  if (!discordId || isOwnerDiscordId(discordId)) return false;
  if (!db.userDevices) db.userDevices = {};
  const existing = db.userDevices[discordId] || { deviceHashes: [], ipHashes: [] };
  const prevDevLen = existing.deviceHashes.length;
  const prevIpLen = existing.ipHashes.length;
  const devChanged = Boolean(deviceHash && !existing.deviceHashes.includes(deviceHash));
  const ipChanged = Boolean(ipHash && !existing.ipHashes.includes(ipHash));
  if (!devChanged && !ipChanged) return false;
  db.userDevices[discordId] = {
    deviceHashes: deviceHash ? appendTrackedHash(existing.deviceHashes, deviceHash) : existing.deviceHashes,
    ipHashes: ipHash ? appendTrackedHash(existing.ipHashes, ipHash) : existing.ipHashes,
  };
  return (
    devChanged ||
    ipChanged ||
    db.userDevices[discordId].deviceHashes.length !== prevDevLen ||
    db.userDevices[discordId].ipHashes.length !== prevIpLen
  );
}

// Global Device + IP Ban Gate: blocks banned devices from opening pages, OAuth, or APIs
// until the admin/owner unbans them. The owner session is always exempt to prevent self-lockout.
app.use((req: Request, res: Response, next: NextFunction) => {
  const { deviceId, deviceHash, ipHash, isNewCookie } = getRequestDeviceContext(req);
  if (isNewCookie) {
    const secure = useSecureCookie();
    res.cookie(DEVICE_COOKIE_NAME, deviceId, {
      httpOnly: true,
      secure,
      sameSite: (secure ? 'none' : 'lax') as 'none' | 'lax',
      path: '/',
      maxAge: DEVICE_COOKIE_MAX_AGE_MS,
    });
  }

  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getSession(sid);
  if (session && isOwnerDiscordId(session.discordId)) {
    next();
    return;
  }

  const match = findActiveDeviceOrIpBan(db.bans, deviceHash, ipHash);
  if (match) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.path.startsWith('/api/')) {
      res.status(403).json({
        error: 'تم حظر هذا الجهاز من الوصول إلى Q1 Host حتى يتم فك الحظر من الإدارة.',
        deviceBanned: true,
        reason: match.ban.reason,
      });
      return;
    }
    res.status(403).type('html').send(renderDeviceBannedHtml(match.ban.reason));
    return;
  }

  next();
});
const pendingBotActions = new Map<string, PendingBotAction>();
const aiChatHistories = new Map<string, AiChatMessage[]>();

function appendAiChatMessage(botId: string, msg: AiChatMessage) {
  const list = aiChatHistories.get(botId) || [];
  list.push(msg);
  if (list.length > 40) list.splice(0, list.length - 40);
  // Keep full image dataUrls only on the 8 most recent messages with attachments to bound RAM.
  let seenWithImages = 0;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i].attachments?.length) {
      seenWithImages += 1;
      if (seenWithImages > 8) {
        list[i] = { ...list[i], attachments: undefined };
      }
    }
  }
  aiChatHistories.set(botId, list);
  return list;
}

function updateChatActionStatus(
  botId: string,
  actionId: string,
  status: 'approved' | 'rejected' | 'succeeded' | 'failed',
) {
  const list = aiChatHistories.get(botId);
  if (!list) return;
  for (const m of list) {
    if (m.proposedAction?.id === actionId) {
      m.actionStatus = status;
    }
  }
}

function getSafeBotWorkDir(botId: string): string {
  try {
    return getBotWorkDir(botId);
  } catch {
    return '';
  }
}

function saveDb() {
  db.sessions = exportSessions();
  persistDb(db);
}

const useSecureCookie = () => isHttpsAppUrl() || process.env['NODE_ENV'] === 'production';

function getBaseCookieOptions() {
  const secure = useSecureCookie();
  return {
    httpOnly: true,
    secure,
    sameSite: (secure ? 'none' : 'lax') as 'none' | 'lax',
    path: '/',
  };
}

function getStateCookieOptions() {
  const secure = useSecureCookie();
  return {
    httpOnly: true,
    secure,
    sameSite: (secure ? 'none' : 'lax') as 'none' | 'lax',
    path: '/auth/callback',
  };
}

function isOAuthConfigured(): boolean {
  return Boolean(process.env['DISCORD_CLIENT_ID'] && process.env['DISCORD_CLIENT_SECRET']);
}

function normalizeSubForAccess(sub: SubscriptionDoc | null | undefined) {
  if (!sub) return null;
  return {
    status: sub.status,
    expiresAtMs: getTimestampMillis(sub.expiresAt),
  };
}

function getBanRecord(discordId: string) {
  return db.bans.find((b) => b.discordId === discordId && b.active) || null;
}

async function stopAllBotsForUser(discordId: string, reason: string): Promise<void> {
  const now = Date.now();
  const stopPromises: Promise<boolean>[] = [];
  for (const bot of Object.values(db.bots)) {
    if (bot.ownerId === discordId) {
      const procInfo = getBotProcessInfo(bot.id);
      if (bot.status !== 'offline' || procInfo.running) {
        stopPromises.push(stopBotProcess(bot.id));
        pendingBotActions.delete(bot.id);
        bot.status = 'offline';
        bot.pingMs = 0;
        bot.uptimeSeconds = 0;
        bot.updatedAt = now;
        appendLogInternal(bot.id, 'system', reason);
      }
    }
  }
  if (stopPromises.length > 0) {
    await Promise.allSettled(stopPromises);
  }
}

function appendLogInternal(botId: string, level: LogLevel, message: string) {
  const list = (db.botLogs[botId] ??= []);
  const entry: BotLogDoc = {
    id: crypto.randomUUID(),
    level,
    message: message.slice(0, 600),
    timestampMs: Date.now(),
    createdAt: Date.now(),
  };
  list.push(entry);
  if (list.length > 250) {
    list.splice(0, list.length - 250);
  }
}

function buildAuthMePayload(discordId: string | null): AuthMeResponse {
  if (!discordId) {
    return {
      authenticated: false,
      oauthConfigured: isOAuthConfigured(),
      ownerDiscordId: OWNER_DISCORD_ID,
      user: null,
      isOwner: false,
      isAdmin: false,
      isBanned: false,
      banReason: null,
      subscription: null,
      requests: [],
    };
  }
  const user = db.users[discordId] || null;
  if (!user) {
    return {
      authenticated: false,
      oauthConfigured: isOAuthConfigured(),
      ownerDiscordId: OWNER_DISCORD_ID,
      user: null,
      isOwner: false,
      isAdmin: false,
      isBanned: false,
      banReason: null,
      subscription: null,
      requests: [],
    };
  }
  const isOwner = isOwnerDiscordId(discordId);
  const isAdmin = isStaffOrOwner(discordId, db.staff);
  const activeBan = getBanRecord(discordId);
  const isBanned = isBannedUser(discordId, db.bans);
  const subscription = db.subscriptions[discordId] || null;
  const requests = db.requests
    .filter((r) => r.userId === discordId)
    .sort((a, b) => (getTimestampMillis(b.createdAt) || 0) - (getTimestampMillis(a.createdAt) || 0));

  const hasSharedBots = Object.values(db.bots).some((b) =>
    (b.collaborators || []).some((c) => c.discordId === discordId),
  );

  return {
    authenticated: true,
    oauthConfigured: isOAuthConfigured(),
    ownerDiscordId: OWNER_DISCORD_ID,
    user,
    isOwner,
    isAdmin,
    isBanned,
    banReason: isBanned ? activeBan?.reason || 'تم حظر هذا الحساب من قبل الإدارة.' : null,
    subscription,
    requests,
    hasSharedBots,
  };
}

function buildBotWithOwner(bot: DiscordBotDoc): AdminBotWithOwner {
  const owner = db.users[bot.ownerId] || null;
  const ownerSubscription = db.subscriptions[bot.ownerId] || null;
  const ownerBanned = isBannedUser(bot.ownerId, db.bans);
  const files = db.botFiles[bot.id] || [];
  const envs = db.botEnvVars[bot.id] || [];
  const hasToken = Boolean(resolvePrimaryBotToken(envs, files).token);
  return {
    ...bot,
    owner,
    ownerSubscription,
    ownerBanned,
    fileCount: files.length,
    hasToken,
  };
}

// Express Request augmentation
interface AuthContext {
  discordId: string;
  user: DiscordUserProfile;
  isOwner: boolean;
  isAdmin: boolean;
  isBanned: boolean;
  subscription: SubscriptionDoc | null;
}

type AuthedRequest = Request & { authCtx?: AuthContext };

// CSRF middleware: validate Origin on all state-changing API requests
function requireTrustedOrigin(req: Request, res: Response, next: NextFunction) {
  if (!isAllowedRequestOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'مصدر الطلب غير موثوق (CSRF protection).' });
    return;
  }
  next();
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getSession(sid);
  if (!session) {
    res.status(401).json({ error: 'يجب تسجيل الدخول عبر ديسكورد أولاً.' });
    return;
  }
  const user = db.users[session.discordId];
  if (!user) {
    res.status(401).json({ error: 'انتهت صلاحية الجلسة. يرجى إعادة تسجيل الدخول.' });
    return;
  }
  req.authCtx = {
    discordId: session.discordId,
    user,
    isOwner: isOwnerDiscordId(session.discordId),
    isAdmin: isStaffOrOwner(session.discordId, db.staff),
    isBanned: isBannedUser(session.discordId, db.bans),
    subscription: db.subscriptions[session.discordId] || null,
  };
  next();
}

function requireNotBanned(req: AuthedRequest, res: Response, next: NextFunction) {
  if (req.authCtx?.isBanned) {
    const ban = getBanRecord(req.authCtx.discordId);
    res.status(403).json({
      error: `هذا الحساب محظور من استخدام المنصة. السبب: ${ban?.reason || 'مخالفة الشروط'}`,
    });
    return;
  }
  next();
}

function requireActiveSubOrAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  const ctx = req.authCtx;
  if (!ctx) {
    res.status(401).json({ error: 'غير مصرح.' });
    return;
  }
  if (ctx.isBanned) {
    res.status(403).json({ error: 'الحساب محظور.' });
    return;
  }
  if (ctx.isAdmin || hasActiveSubRecord(normalizeSubForAccess(ctx.subscription))) {
    next();
    return;
  }
  res.status(403).json({ error: 'يلزم وجود اشتراك نشط للوصول إلى لوحة التحكم.' });
}

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  const ctx = req.authCtx;
  if (!ctx || !ctx.isAdmin || ctx.isBanned) {
    res.status(403).json({ error: 'هذه اللوحة مخصصة للمالك والإدارة المعتمدة فقط.' });
    return;
  }
  next();
}

function requireOwner(req: AuthedRequest, res: Response, next: NextFunction) {
  const ctx = req.authCtx;
  if (!ctx || !ctx.isOwner) {
    res.status(403).json({ error: 'هذا الإجراء متاح فقط لمالك المنصة الأساسي.' });
    return;
  }
  next();
}

const FULL_BOT_PERMISSIONS: BotCollaboratorPermissions = {
  canViewConsole: true,
  canSendCommands: true,
  canStart: true,
  canStop: true,
  canRestart: true,
  canEditFiles: true,
  canDeleteFiles: true,
  canManagePackages: true,
  canManageDatabase: true,
  canManageEnv: true,
  canEditSettings: true,
};

function sanitizePermissions(raw: unknown): BotCollaboratorPermissions {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    canViewConsole: obj['canViewConsole'] !== false,
    canSendCommands: Boolean(obj['canSendCommands']),
    canStart: Boolean(obj['canStart']),
    canStop: Boolean(obj['canStop']),
    canRestart: Boolean(obj['canRestart']),
    canEditFiles: Boolean(obj['canEditFiles']),
    canDeleteFiles: Boolean(obj['canDeleteFiles']),
    canManagePackages: Boolean(obj['canManagePackages']),
    canManageDatabase: Boolean(obj['canManageDatabase']),
    canManageEnv: Boolean(obj['canManageEnv']),
    canEditSettings: Boolean(obj['canEditSettings']),
  };
}

function isBotOwnerOrAdmin(ctx: AuthContext, bot: DiscordBotDoc): boolean {
  if (ctx.isBanned) return false;
  return ctx.isAdmin || bot.ownerId === ctx.discordId;
}

function resolveBotPermissions(
  ctx: AuthContext,
  bot: DiscordBotDoc,
): BotCollaboratorPermissions | null {
  if (ctx.isBanned) return null;
  if (ctx.isAdmin || bot.ownerId === ctx.discordId) {
    return { ...FULL_BOT_PERMISSIONS };
  }
  const collab = (bot.collaborators || []).find((c) => c.discordId === ctx.discordId);
  if (!collab) return null;
  return sanitizePermissions(collab.permissions);
}

function canManageBot(ctx: AuthContext, bot: DiscordBotDoc): boolean {
  return resolveBotPermissions(ctx, bot) !== null;
}

function enrichCollaborators(bot: DiscordBotDoc): BotCollaboratorDoc[] {
  return (bot.collaborators || []).map((c) => {
    const p = db.users[c.discordId];
    return {
      ...c,
      permissions: sanitizePermissions(c.permissions),
      username: p?.username || c.username,
      globalName: p?.globalName || c.globalName,
      avatarUrl: p?.avatarUrl || c.avatarUrl || formatDiscordAvatarUrl(c.discordId, null, '0'),
    };
  });
}

function userHasAnySharedBot(discordId: string): boolean {
  return Object.values(db.bots).some((b) =>
    (b.collaborators || []).some((c) => c.discordId === discordId),
  );
}

function requireBotWorkspaceAccess(req: AuthedRequest, res: Response, next: NextFunction) {
  const ctx = req.authCtx;
  if (!ctx) {
    res.status(401).json({ error: 'غير مصرح.' });
    return;
  }
  if (ctx.isBanned) {
    res.status(403).json({ error: 'الحساب محظور.' });
    return;
  }
  if (
    ctx.isAdmin ||
    hasActiveSubRecord(normalizeSubForAccess(ctx.subscription)) ||
    userHasAnySharedBot(ctx.discordId)
  ) {
    next();
    return;
  }
  res.status(403).json({ error: 'يلزم وجود اشتراك نشط أو صلاحية مطور للوصول إلى هذا البوت.' });
}

function detectStartupWarning(bot: DiscordBotDoc): string | null {
  const envs = db.botEnvVars[bot.id] || [];
  const files = db.botFiles[bot.id] || [];
  const resolved = resolvePrimaryBotToken(envs, files);
  if (!resolved.token) {
    return 'لم يتم العثور على توكن ديسكورد صالح في ملف .env أو داخل ملفات البوت (مثل config.json).';
  }
  const pkgFile = files.find((f) => f.path === 'package.json');
  if (pkgFile) {
    try {
      JSON.parse(pkgFile.content);
    } catch {
      return 'يوجد خطأ في صياغة ملف package.json (JSON غير صالح).';
    }
  }
  const dbFile = files.find((f) => f.path === 'database.json');
  if (dbFile) {
    try {
      JSON.parse(dbFile.content);
    } catch {
      return 'يوجد خطأ في صياغة ملف database.json (JSON غير صالح).';
    }
  }
  const entryMatch = bot.startCommand.match(/([^\s]+\.(js|mjs|cjs|ts|py))/i);
  if (entryMatch) {
    const entryPath = entryMatch[1];
    const entryExists = files.some((f) => f.path === entryPath || f.path.endsWith(`/${entryPath}`));
    if (!entryExists && files.length > 0) {
      return `ملف التشغيل المحدد في أمر التشغيل (${entryPath}) غير موجود في ملفات البوت.`;
    }
  }
  return null;
}

function createBotProcessCallbacks(botId: string) {
  let logSaveTimer: NodeJS.Timeout | null = null;
  const scheduleLogSave = () => {
    if (logSaveTimer) return;
    logSaveTimer = setTimeout(() => {
      logSaveTimer = null;
      saveDb();
    }, 1000);
  };

  return {
    onLog: (level: LogLevel, message: string) => {
      if (!db.bots[botId]) return;
      appendLogInternal(botId, level, message);
      scheduleLogSave();
    },
    onNeedsAction: (action: PendingBotAction) => {
      if (!db.bots[botId]) return;
      pendingBotActions.set(botId, action);
      saveDb();
    },
    onExit: (code: number | null, signal: NodeJS.Signals | null, wasManualStop: boolean) => {
      const target = db.bots[botId];
      if (!target) return;
      if (wasManualStop) {
        target.status = 'offline';
        target.pingMs = 0;
        target.uptimeSeconds = 0;
        appendLogInternal(target.id, 'system', '[STOPPED] تم إيقاف عملية البوت بنجاح.');
      } else if (code === 0) {
        target.status = 'offline';
        target.pingMs = 0;
        target.uptimeSeconds = 0;
        appendLogInternal(
          target.id,
          'warn',
          `[EXITED] توقف البوت طبيعياً (code: 0${signal ? `, signal: ${signal}` : ''}).`,
        );
      } else {
        target.status = 'error';
        target.pingMs = 0;
        target.uptimeSeconds = 0;
        appendLogInternal(
          target.id,
          'error',
          `[CRASH] توقف البوت بسبب خطأ (exit code: ${code ?? 'unknown'}${signal ? `, signal: ${signal}` : ''}).`,
        );
        if (process.env['GEMINI_API_KEY']) {
          const currentFiles = db.botFiles[target.id] || [];
          const currentEnvs = db.botEnvVars[target.id] || [];
          const currentDetected = getSafeDetectedTokens(currentFiles);
          const currentResolved = resolvePrimaryBotToken(currentEnvs, currentFiles);
          const existingAction = pendingBotActions.get(target.id) || null;
          void diagnoseBotIssue({
            botName: target.name,
            runtime: target.runtime,
            startCommand: target.startCommand,
            hasToken: Boolean(currentResolved.token),
            envKeys: currentEnvs.map((e) => e.key),
            files: currentFiles,
            logs: db.botLogs[target.id] || [],
            detectedTokens: currentDetected,
            botWorkDir: getSafeBotWorkDir(target.id),
            userNote: `توقف البوت أثناء التشغيل برمز خروج ${code ?? 'unknown'}. لا تنفذ أي إجراء — اقترح الحل واشرح ماذا سيحدث للموافقة أولاً.`,
          })
            .then((diag) => {
              if (!db.bots[target.id]) return;
              appendLogInternal(
                target.id,
                'system',
                `[AI CHECK] ${diag.summary} — السبب: ${diag.rootCause}`,
              );
              // Store AI proposal ONLY for user approval (never auto-execute!)
              if (diag.proposedAction) {
                if (!existingAction) {
                  pendingBotActions.set(target.id, diag.proposedAction);
                  appendLogInternal(
                    target.id,
                    'system',
                    `[APPROVAL NEEDED] جهّز الذكاء الاصطناعي حلاً مقترحاً (${diag.proposedAction.titleAr}) — بانتظار موافقتك قبل التنفيذ.`,
                  );
                } else if (existingAction.source === 'auto_detector' && diag.proposedAction.type === existingAction.type) {
                  // Enrich the deterministic card with AI's deeper explanation & impact list
                  pendingBotActions.set(target.id, {
                    ...existingAction,
                    source: 'ai_gemini',
                    problemAr: diag.summary || existingAction.problemAr,
                    reasonAr: diag.rootCause || existingAction.reasonAr,
                    whatWillHappenAr:
                      diag.whatWillHappenAr && diag.whatWillHappenAr.length > 0
                        ? diag.whatWillHappenAr
                        : existingAction.whatWillHappenAr,
                  });
                }
              }
              saveDb();
            })
            .catch(() => {
              // Keep real crash log clean if Gemini API is unavailable
            });
        }
      }
      target.updatedAt = Date.now();
      saveDb();
    },
  };
}

async function launchRealBot(bot: DiscordBotDoc): Promise<{ started: boolean; error?: string }> {
  const envs = db.botEnvVars[bot.id] || [];
  const files = db.botFiles[bot.id] || [];
  const resolved = resolvePrimaryBotToken(envs, files);
  const fileTokens = getSafeDetectedTokens(files).filter((t) => t.hasValue && !t.isPlaceholder);

  pendingBotActions.delete(bot.id);

  if (resolved.source === 'file' && fileTokens.length > 0) {
    const labels = fileTokens
      .map((t) => (t.label ? `${t.label}` : t.jsonPath || t.keyName))
      .slice(0, 8)
      .join('، ');
    const filesList = Array.from(new Set(fileTokens.map((t) => t.filePath))).join('، ');
    appendLogInternal(
      bot.id,
      'system',
      `[AUTO-TOKEN] تم اكتشاف ${fileTokens.length} توكن تلقائياً داخل الملفات (${filesList}: ${labels}) — لا حاجة لإضافتها في .env.`,
    );
  }

  const callbacks = createBotProcessCallbacks(bot.id);
  try {
    await startBotProcess({
      bot,
      files,
      envVars: envs,
      resolvedPrimaryToken: resolved.token || undefined,
      ...callbacks,
    });
    return { started: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'فشل تشغيل البوت على السيرفر.';
    appendLogInternal(bot.id, 'error', `[RUNNER ERROR] ${msg}`);
    return { started: false, error: msg };
  }
}

// =========================================================================
// 1. DISCORD OAUTH 2.0 ROUTES
// =========================================================================

app.get('/api/auth/url', (_req, res) => {
  const clientId = process.env['DISCORD_CLIENT_ID'];
  const clientSecret = process.env['DISCORD_CLIENT_SECRET'];
  if (!clientId || !clientSecret) {
    res.status(400).json({
      error:
        'إعدادات Discord OAuth غير مضافة بعد. يرجى إضافة DISCORD_CLIENT_ID و DISCORD_CLIENT_SECRET في إعدادات Secrets.',
    });
    return;
  }

  const { state, nonce } = createOAuthState();
  res.cookie(STATE_COOKIE_NAME, nonce, {
    ...getStateCookieOptions(),
    maxAge: 10 * 60 * 1000,
  });

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getRedirectUri('/auth/callback'),
    response_type: 'code',
    scope: DISCORD_SCOPE,
    state,
    prompt: 'consent',
  });
  res.json({ url: `${DISCORD_AUTHORIZE_URL}?${params.toString()}` });
});

app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
  const error = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
  const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
  const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
  const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

  res.clearCookie(STATE_COOKIE_NAME, getStateCookieOptions());

  if (error || !code || !consumeOAuthState(state, stateNonce)) {
    res.status(400).type('html').send(renderOAuthCallbackHtml(false, error || 'Invalid OAuth state'));
    return;
  }

  try {
    const tokenResp = await fetch(DISCORD_TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams({
        client_id: process.env['DISCORD_CLIENT_ID'] || '',
        client_secret: process.env['DISCORD_CLIENT_SECRET'] || '',
        grant_type: 'authorization_code',
        code,
        redirect_uri: getRedirectUri('/auth/callback'),
      }),
    });

    const tokenData = (await tokenResp.json()) as {
      access_token?: string;
      token_type?: string;
      error?: string;
      error_description?: string;
    };
    if (!tokenResp.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || tokenData.error || 'Token exchange failed');
    }

    const meResp = await fetch(DISCORD_ME_URL, {
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        Accept: 'application/json',
      },
    });
    if (!meResp.ok) {
      throw new Error('Failed to fetch Discord profile');
    }

    const me = (await meResp.json()) as {
      id: string;
      username: string;
      global_name?: string | null;
      discriminator?: string;
      avatar?: string | null;
      banner?: string | null;
      banner_color?: string | null;
      accent_color?: number | null;
      email?: string | null;
      verified?: boolean;
      locale?: string;
      mfa_enabled?: boolean;
      flags?: number;
      public_flags?: number;
      premium_type?: number;
    };

    const now = Date.now();
    const existing = db.users[me.id];
    const profile: DiscordUserProfile = {
      discordId: me.id,
      username: me.username,
      globalName: me.global_name || me.username,
      discriminator: me.discriminator || '0',
      avatarHash: me.avatar || null,
      avatarUrl: formatDiscordAvatarUrl(me.id, me.avatar, me.discriminator),
      bannerHash: me.banner || null,
      bannerUrl: formatDiscordBannerUrl(me.id, me.banner),
      bannerColor: me.banner_color || null,
      accentColor: me.accent_color ?? null,
      email: me.email || '',
      verified: Boolean(me.verified),
      locale: me.locale || 'ar',
      mfaEnabled: Boolean(me.mfa_enabled),
      flags: me.flags ?? 0,
      publicFlags: me.public_flags ?? 0,
      premiumType: me.premium_type ?? 0,
      createdAtMs: existing?.createdAtMs || now,
      accountCreatedAtMs: getDiscordAccountCreatedAtMs(me.id),
      firstLoginAtMs: existing?.firstLoginAtMs || now,
      lastLoginAtMs: now,
      loginCount: (existing?.loginCount || 0) + 1,
    };

    db.users[me.id] = profile;
    const { deviceHash, ipHash } = getRequestDeviceContext(req);
    recordUserDevice(me.id, deviceHash, ipHash);

    // If this Discord account is already banned, bind its current device/IP too and block login
    if (isBannedUser(me.id, db.bans)) {
      const activeBan = getBanRecord(me.id);
      if (activeBan && !isOwnerDiscordId(me.id)) {
        if (deviceHash) activeBan.deviceHashes = appendTrackedHash(activeBan.deviceHashes, deviceHash);
        if (ipHash) activeBan.ipHashes = appendTrackedHash(activeBan.ipHashes, ipHash);
      }
      saveDb();
      res.status(403).type('html').send(
        renderDeviceBannedHtml(activeBan?.reason || 'تم حظر هذا الحساب والجهاز من قبل الإدارة.'),
      );
      return;
    }

    const sessionId = createSession(me.id);
    saveDb();

    res.cookie(SESSION_COOKIE_NAME, sessionId, {
      ...getBaseCookieOptions(),
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });
    res.type('html').send(renderOAuthCallbackHtml(true));
  } catch (err) {
    console.error('Discord OAuth callback error:', err);
    res.status(500).type('html').send(renderOAuthCallbackHtml(false, 'تعذر إكمال تسجيل الدخول عبر ديسكورد'));
  }
});

app.get('/api/auth/me', (req, res) => {
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getSession(sid);
  if (session) {
    const { deviceHash, ipHash } = getRequestDeviceContext(req);
    if (recordUserDevice(session.discordId, deviceHash, ipHash)) {
      saveDb();
    }
  }
  res.json(buildAuthMePayload(session?.discordId || null));
});

app.post('/api/auth/logout', requireTrustedOrigin, (req, res) => {
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  deleteSession(sid);
  saveDb();
  res.clearCookie(SESSION_COOKIE_NAME, getBaseCookieOptions());
  res.json({ ok: true });
});

// =========================================================================
// 2. SUBSCRIPTION GATE (REDEEM CODE & SUBMIT REQUEST)
// =========================================================================

app.get('/api/plans', (_req, res) => {
  const ordered: PlanId[] = ['starter', 'pro', 'enterprise'];
  res.json({ plans: ordered.map((id) => db.plans[id] || PLAN_CATALOG[id]) });
});

app.post('/api/subscriptions/redeem', requireTrustedOrigin, requireAuth, requireNotBanned, (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const rawCode = typeof req.body?.code === 'string' ? req.body.code : '';
  const code = normalizeActivationCode(rawCode);
  const entry = db.codes[code];
  if (!entry) {
    res.status(404).json({ error: 'كود التفعيل غير موجود. تحقق من كتابته بشكل صحيح.' });
    return;
  }
  if (entry.isUsed) {
    res.status(409).json({ error: 'تم استخدام كود التفعيل هذا مسبقاً.' });
    return;
  }
  const spec = db.plans[entry.planId] || PLAN_CATALOG[entry.planId];
  const now = Date.now();
  const existingSub = db.subscriptions[ctx.discordId];
  const existingExpiry = getTimestampMillis(existingSub?.expiresAt) || now;
  const baseMs = existingExpiry > now && existingSub?.status === 'active' ? existingExpiry : now;
  const expiresAt = baseMs + entry.durationDays * 86_400_000;
  const resolvedMaxBots =
    typeof entry.maxBots === 'number' && entry.maxBots >= 1 ? entry.maxBots : spec.maxBots;
  const resolvedAllowTemplates = entry.allowTemplates === true;

  entry.isUsed = true;
  entry.usedBy = ctx.discordId;
  entry.usedByEmail = ctx.user.email || ctx.user.username;
  entry.updatedAt = now;

  db.subscriptions[ctx.discordId] = {
    userId: ctx.discordId,
    userEmail: ctx.user.email || '',
    displayName: ctx.user.globalName || ctx.user.username,
    planId: entry.planId,
    status: 'active',
    maxBots: resolvedMaxBots,
    maxRamMb: spec.maxRamMb,
    maxStorageMb: spec.maxStorageMb,
    allowTemplates: resolvedAllowTemplates,
    activatedByCode: code,
    startsAt: now,
    expiresAt,
    createdAt: existingSub?.createdAt || now,
    updatedAt: now,
  };
  saveDb();

  res.json({ planId: entry.planId, durationDays: entry.durationDays, subscription: db.subscriptions[ctx.discordId] });
});

app.post('/api/requests', requireTrustedOrigin, requireAuth, requireNotBanned, (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const planId = (['starter', 'pro', 'enterprise'].includes(req.body?.planId)
    ? req.body.planId
    : 'pro') as PlanId;
  const billingCycle = (['monthly', 'quarterly', 'yearly'].includes(req.body?.billingCycle)
    ? req.body.billingCycle
    : 'monthly') as BillingCycle;
  const requestType = (['new', 'upgrade', 'renew'].includes(req.body?.requestType)
    ? req.body.requestType
    : 'new') as RequestType;
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : '';

  const now = Date.now();
  const doc = {
    id: crypto.randomUUID(),
    userId: ctx.discordId,
    userEmail: ctx.user.email || '',
    displayName: ctx.user.globalName || ctx.user.username,
    discordUsername: `@${ctx.user.username} (${ctx.discordId})`,
    planId,
    billingCycle,
    requestType,
    note,
    status: 'pending' as const,
    adminNote: '',
    createdAt: now,
    updatedAt: now,
  };
  db.requests.push(doc);
  saveDb();
  res.status(201).json({ request: doc });
});

// =========================================================================
// 3. HOSTED BOTS WORKSPACE API (ENFORCES SUBSCRIPTION + OWNERSHIP)
// =========================================================================

app.get('/api/bots', requireAuth, requireBotWorkspaceAccess, (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const bots = Object.values(db.bots)
    .filter((b) => {
      if (b.ownerId === ctx.discordId) return true;
      return (b.collaborators || []).some((c) => c.discordId === ctx.discordId);
    })
    .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
    .map((b) => {
      const isShared = b.ownerId !== ctx.discordId;
      const ownerProfile = db.users[b.ownerId];
      const perms = resolveBotPermissions(ctx, b) || { ...FULL_BOT_PERMISSIONS };
      return {
        ...b,
        isShared,
        ownerDisplayName: isShared ? ownerProfile?.globalName || ownerProfile?.username || b.ownerId : undefined,
        myPermissions: perms,
        collaborators: isBotOwnerOrAdmin(ctx, b) ? enrichCollaborators(b) : undefined,
      };
    });
  res.json({ bots });
});

app.post('/api/bots', requireTrustedOrigin, requireAuth, requireActiveSubOrAdmin, (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const nameErr = validateBotName(name);
  if (nameErr) {
    res.status(400).json({ error: nameErr });
    return;
  }

  const runtime = (['nodejs20', 'python312', 'bun1'].includes(req.body?.runtime)
    ? req.body.runtime
    : 'nodejs20') as BotRuntime;
  const template = (['moderation', 'music', 'tickets', 'welcome', 'custom'].includes(req.body?.template)
    ? req.body.template
    : 'moderation') as BotTemplate;
  const ramLimitMb = Number(req.body?.ramLimitMb) || 512;
  const cpuLimitPct = Number(req.body?.cpuLimitPct) || 100;
  const clientId = typeof req.body?.clientId === 'string' ? req.body.clientId.replace(/[^\d]/g, '').slice(0, 22) : '';
  const description = typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 240) : '';
  const startCommand =
    typeof req.body?.startCommand === 'string' && req.body.startCommand.trim()
      ? req.body.startCommand.trim().slice(0, 120)
      : getDefaultStartCommand(runtime);
  const autoRestart = req.body?.autoRestart !== false;

  const userBots = Object.values(db.bots).filter((b) => b.ownerId === ctx.discordId);
  const usedRamMb = userBots.reduce((acc, b) => acc + b.ramLimitMb, 0);
  const quota = canCreateBot(ctx.subscription, ctx.isAdmin, userBots.length, ramLimitMb, usedRamMb);
  if (!quota.allowed) {
    res.status(403).json({ error: quota.reason || 'تجاوزت حدود الباقة المتاحة.' });
    return;
  }

  const now = Date.now();
  const id = crypto.randomUUID();
  const bot: DiscordBotDoc = {
    id,
    ownerId: ctx.discordId,
    name,
    description,
    runtime,
    template,
    status: 'offline',
    clientId,
    startCommand,
    ramLimitMb,
    cpuLimitPct,
    autoRestart,
    guildCount: 0,
    pingMs: 0,
    uptimeSeconds: 0,
    lastStartedAtMs: 0,
    createdAt: now,
    updatedAt: now,
  };
  db.bots[id] = bot;

  const incomingFiles = Array.isArray(req.body?.initialFiles) ? req.body.initialFiles : null;
  const starterFiles = incomingFiles && incomingFiles.length > 0 ? incomingFiles : getStarterFiles(runtime, template, name);
  db.botFiles[id] = starterFiles.slice(0, 30).map((f: { id?: string; path: string; language?: FileLanguage; content: string }) => {
    const cleanPath = String(f.path || 'index.js').slice(0, 120);
    const content = String(f.content ?? '').slice(0, 65000);
    return {
      id: f.id ? sanitizeIdSegment(f.id) : sanitizeIdSegment(cleanPath),
      path: cleanPath,
      language: f.language || detectLanguageFromPath(cleanPath),
      content,
      sizeBytes: Buffer.byteLength(content, 'utf8'),
      updatedAt: now,
    };
  });

  db.botEnvVars[id] = [
    { id: 'DISCORD_TOKEN', key: 'DISCORD_TOKEN', value: '', isSecret: true, updatedAt: now },
    { id: 'PREFIX', key: 'PREFIX', value: '!', isSecret: false, updatedAt: now },
  ];
  appendLogInternal(id, 'system', `تم إنشاء لوحة البوت "${name}" بنجاح.`);
  appendLogInternal(id, 'info', 'أضف DISCORD_TOKEN في ملف .env ثم اضغط تشغيل.');
  saveDb();

  res.status(201).json({ bot });
});

app.post('/api/bots/bulk-power', requireTrustedOrigin, requireAuth, requireActiveSubOrAdmin, async (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const nextStatus = req.body?.status === 'online' ? 'online' : 'offline';
  const now = Date.now();
  let updated = 0;
  for (const bot of Object.values(db.bots)) {
    if (bot.ownerId !== ctx.discordId) continue;
    if (nextStatus === 'online') {
      const warn = detectStartupWarning(bot);
      if (warn) {
        bot.status = 'error';
        bot.pingMs = 0;
        bot.uptimeSeconds = 0;
        appendLogInternal(bot.id, 'error', `[STARTUP ERROR] ${warn}`);
      } else {
        bot.status = 'online';
        bot.lastStartedAtMs = now;
        const result = await launchRealBot(bot);
        if (!result.started) {
          bot.status = 'error';
          bot.uptimeSeconds = 0;
        }
      }
    } else {
      await stopBotProcess(bot.id);
      bot.status = 'offline';
      bot.pingMs = 0;
      bot.uptimeSeconds = 0;
      appendLogInternal(bot.id, 'system', `[BULK STOP] تم إيقاف ${bot.name}.`);
    }
    bot.updatedAt = now;
    updated += 1;
  }
  saveDb();
  res.json({ updated });
});

app.get('/api/bots/:botId', requireAuth, requireBotWorkspaceAccess, (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  const perms = resolveBotPermissions(ctx, bot);
  if (!perms) {
    res.status(403).json({ error: 'لا تملك صلاحية عرض هذا البوت.' });
    return;
  }
  const ownerOrAdmin = isBotOwnerOrAdmin(ctx, bot);
  const rawEnvs = db.botEnvVars[bot.id] || [];
  const safeEnvs = perms.canManageEnv
    ? rawEnvs
    : rawEnvs.map((e) => ({
        ...e,
        value: e.isSecret ? '' : e.value,
      }));
  const botFiles = db.botFiles[bot.id] || [];
  const detectedTokens = getSafeDetectedTokens(botFiles);
  const procInfo = getBotProcessInfo(bot.id);
  const liveUptime = procInfo.running ? procInfo.uptimeSeconds : 0;
  res.json({
    bot: {
      ...bot,
      uptimeSeconds: liveUptime,
      isShared: bot.ownerId !== ctx.discordId,
      myPermissions: perms,
    },
    files: botFiles,
    envVars: safeEnvs,
    logs: perms.canViewConsole ? db.botLogs[bot.id] || [] : [],
    collaborators: ownerOrAdmin ? enrichCollaborators(bot) : [],
    myPermissions: perms,
    isBotOwnerOrAdmin: ownerOrAdmin,
    detectedTokens,
    pendingAction: pendingBotActions.get(bot.id) || null,
    botWorkDir: getSafeBotWorkDir(bot.id),
  });
});

app.patch('/api/bots/:botId', requireTrustedOrigin, requireAuth, requireBotWorkspaceAccess, (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  const perms = resolveBotPermissions(ctx, bot);
  if (!perms || !perms.canEditSettings) {
    res.status(403).json({ error: 'لا تملك صلاحية تعديل إعدادات هذا البوت.' });
    return;
  }
  if (typeof req.body?.name === 'string') {
    const err = validateBotName(req.body.name);
    if (err) {
      res.status(400).json({ error: err });
      return;
    }
    bot.name = req.body.name.trim();
  }
  if (typeof req.body?.description === 'string') bot.description = req.body.description.trim().slice(0, 240);
  if (['nodejs20', 'python312', 'bun1'].includes(req.body?.runtime)) bot.runtime = req.body.runtime as BotRuntime;
  if (typeof req.body?.clientId === 'string') bot.clientId = req.body.clientId.replace(/[^\d]/g, '').slice(0, 22);
  if (typeof req.body?.startCommand === 'string' && req.body.startCommand.trim()) {
    bot.startCommand = req.body.startCommand.trim().slice(0, 120);
  }
  if (typeof req.body?.autoRestart === 'boolean') bot.autoRestart = req.body.autoRestart;
  bot.updatedAt = Date.now();
  appendLogInternal(bot.id, 'system', `تم تحديث إعدادات اللوحة بواسطة ${ctx.user.username}.`);
  saveDb();
  res.json({ bot: { ...bot, isShared: bot.ownerId !== ctx.discordId, myPermissions: perms } });
});

app.delete('/api/bots/:botId', requireTrustedOrigin, requireAuth, requireActiveSubOrAdmin, async (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  if (!isBotOwnerOrAdmin(ctx, bot)) {
    res.status(403).json({ error: 'فقط مالك البوت أو الإدارة يمكنهم حذف اللوحة.' });
    return;
  }
  await deleteBotWorkDir(bot.id);
  pendingBotActions.delete(bot.id);
  aiChatHistories.delete(bot.id);
  delete db.bots[bot.id];
  delete db.botFiles[bot.id];
  delete db.botEnvVars[bot.id];
  delete db.botLogs[bot.id];
  saveDb();
  res.json({ ok: true });
});

app.post('/api/bots/:botId/transfer', requireTrustedOrigin, requireAuth, requireActiveSubOrAdmin, (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  if (!isBotOwnerOrAdmin(ctx, bot)) {
    res.status(403).json({ error: 'فقط مالك البوت أو الإدارة يمكنهم نقل الملكية.' });
    return;
  }
  const targetDiscordId =
    typeof req.body?.targetDiscordId === 'string' ? req.body.targetDiscordId.trim() : '';
  if (!isValidDiscordSnowflake(targetDiscordId)) {
    res.status(400).json({ error: 'آيدي ديسكورد المستلم غير صحيح (يجب أن يكون 17 إلى 20 رقماً).' });
    return;
  }
  if (targetDiscordId === bot.ownerId) {
    res.status(400).json({ error: 'البوت مسجل بالفعل لنفس هذا الحساب.' });
    return;
  }
  if (isBannedUser(targetDiscordId, db.bans)) {
    res.status(403).json({ error: 'لا يمكن نقل الملكية إلى حساب محظور.' });
    return;
  }

  const previousOwnerId = bot.ownerId;
  bot.ownerId = targetDiscordId;
  bot.updatedAt = Date.now();
  appendLogInternal(
    bot.id,
    'system',
    `[TRANSFER] تم نقل ملكية البوت من ${previousOwnerId} إلى ${targetDiscordId} بواسطة ${ctx.user.username}.`,
  );
  saveDb();

  const targetProfile = db.users[targetDiscordId];
  res.json({
    ok: true,
    bot: buildBotWithOwner(bot),
    previousOwnerId,
    targetDiscordId,
    targetUser: targetProfile
      ? {
          discordId: targetProfile.discordId,
          username: targetProfile.username,
          globalName: targetProfile.globalName,
          avatarUrl: targetProfile.avatarUrl,
        }
      : null,
  });
});

app.post('/api/bots/:botId/power', requireTrustedOrigin, requireAuth, requireBotWorkspaceAccess, async (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  const perms = resolveBotPermissions(ctx, bot);
  if (!perms) {
    res.status(403).json({ error: 'غير مصرح بالتحكم بهذا البوت.' });
    return;
  }
  const status = (['online', 'offline', 'starting', 'error'].includes(req.body?.status)
    ? req.body.status
    : 'offline') as BotStatus;
  const action =
    req.body?.action === 'start' || req.body?.action === 'stop' || req.body?.action === 'restart'
      ? (req.body.action as 'start' | 'stop' | 'restart')
      : status === 'offline'
        ? 'stop'
        : bot.status === 'online'
          ? 'restart'
          : 'start';

  if (action === 'start' && !perms.canStart) {
    res.status(403).json({ error: 'لا تملك صلاحية تشغيل هذا البوت.' });
    return;
  }
  if (action === 'stop' && !perms.canStop) {
    res.status(403).json({ error: 'لا تملك صلاحية إيقاف هذا البوت.' });
    return;
  }
  if (action === 'restart' && !perms.canRestart) {
    res.status(403).json({ error: 'لا تملك صلاحية إعادة تشغيل هذا البوت.' });
    return;
  }

  const logMessage = typeof req.body?.logMessage === 'string' ? req.body.logMessage.slice(0, 500) : '';
  const now = Date.now();
  let startupWarning: string | null = status === 'online' ? detectStartupWarning(bot) : null;

  if (
    (action === 'start' || action === 'restart') &&
    !ctx.isAdmin &&
    !isSubscriptionActive(db.subscriptions[bot.ownerId])
  ) {
    await stopBotProcess(bot.id);
    bot.status = 'offline';
    bot.pingMs = 0;
    bot.uptimeSeconds = 0;
    bot.updatedAt = now;
    saveDb();
    res.status(402).json({
      error: 'انتهى اشتراك صاحب البوت — يرجى السداد وتجديد الاشتراك لإعادة تشغيل البوت.',
      subscriptionExpired: true,
    });
    return;
  }

  if (status === 'offline' || action === 'stop') {
    const hadProc = await stopBotProcess(bot.id);
    pendingBotActions.delete(bot.id);
    bot.status = 'offline';
    bot.pingMs = 0;
    bot.uptimeSeconds = 0;
    if (!hadProc && logMessage) {
      appendLogInternal(bot.id, 'system', logMessage);
    }
  } else if (startupWarning) {
    await stopBotProcess(bot.id);
    bot.status = 'error';
    bot.pingMs = 0;
    bot.uptimeSeconds = 0;
    appendLogInternal(bot.id, 'error', `[STARTUP ERROR] ${startupWarning}`);
  } else {
    bot.status = 'online';
    bot.pingMs = 0;
    bot.uptimeSeconds = 0;
    bot.lastStartedAtMs = now;
    if (logMessage) appendLogInternal(bot.id, 'system', logMessage);
    const launchRes = await launchRealBot(bot);
    if (!launchRes.started) {
      bot.status = 'error';
      startupWarning = launchRes.error || 'تعذر تشغيل عملية البوت على السيرفر.';
    }
  }

  bot.updatedAt = now;
  saveDb();
  const procInfo = getBotProcessInfo(bot.id);
  res.json({
    bot: {
      ...bot,
      uptimeSeconds: procInfo.running ? procInfo.uptimeSeconds : 0,
      isShared: bot.ownerId !== ctx.discordId,
      myPermissions: perms,
    },
    logs: perms.canViewConsole ? db.botLogs[bot.id] || [] : [],
    startupWarning,
    pendingAction: pendingBotActions.get(bot.id) || null,
    botWorkDir: getSafeBotWorkDir(bot.id),
  });
});

app.put('/api/bots/:botId/files', requireTrustedOrigin, requireAuth, requireBotWorkspaceAccess, (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  const perms = resolveBotPermissions(ctx, bot);
  if (!perms) {
    res.status(403).json({ error: 'غير مصرح بتعديل ملفات هذا البوت.' });
    return;
  }
  const filePath = typeof req.body?.path === 'string' ? req.body.path.trim() : '';
  const err = validateFilePath(filePath);
  if (err) {
    res.status(400).json({ error: err });
    return;
  }
  const isPkgFile = filePath === 'package.json' || filePath === 'requirements.txt';
  const isDbFile = filePath === 'database.json';
  const allowed = isPkgFile
    ? perms.canManagePackages || perms.canEditFiles
    : isDbFile
      ? perms.canManageDatabase || perms.canEditFiles
      : perms.canEditFiles;
  if (!allowed) {
    res.status(403).json({ error: 'لا تملك صلاحية تعديل هذا الملف.' });
    return;
  }

  const content = typeof req.body?.content === 'string' ? req.body.content : '';
  if (content.length > 65000) {
    res.status(400).json({ error: 'حجم الملف يتجاوز الحد المسموح (65KB).' });
    return;
  }
  const id = typeof req.body?.id === 'string' && req.body.id ? sanitizeIdSegment(req.body.id) : sanitizeIdSegment(filePath);
  const language = (req.body?.language as FileLanguage) || detectLanguageFromPath(filePath);
  const now = Date.now();
  const list = (db.botFiles[bot.id] ??= []);
  const fileDoc: BotFileDoc = {
    id,
    path: filePath,
    language,
    content,
    sizeBytes: Buffer.byteLength(content, 'utf8'),
    updatedAt: now,
  };
  const idx = list.findIndex((f) => f.id === id);
  if (idx >= 0) {
    list[idx] = fileDoc;
  } else {
    list.push(fileDoc);
  }
  saveDb();
  res.json({ file: fileDoc, files: list });
});

app.delete('/api/bots/:botId/files/:fileId', requireTrustedOrigin, requireAuth, requireBotWorkspaceAccess, (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  const perms = resolveBotPermissions(ctx, bot);
  if (!perms || !perms.canDeleteFiles) {
    res.status(403).json({ error: 'لا تملك صلاحية حذف ملفات هذا البوت.' });
    return;
  }
  db.botFiles[bot.id] = (db.botFiles[bot.id] || []).filter((f) => f.id !== req.params.fileId);
  saveDb();
  res.json({ files: db.botFiles[bot.id] });
});

app.put('/api/bots/:botId/env', requireTrustedOrigin, requireAuth, requireBotWorkspaceAccess, (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  const perms = resolveBotPermissions(ctx, bot);
  if (!perms || !perms.canManageEnv) {
    res.status(403).json({ error: 'لا تملك صلاحية تعديل متغيرات البيئة أو التوكن.' });
    return;
  }
  const key = typeof req.body?.key === 'string' ? req.body.key.trim().toUpperCase() : '';
  const err = validateEnvKey(key);
  if (err) {
    res.status(400).json({ error: err });
    return;
  }
  const value = typeof req.body?.value === 'string' ? req.body.value.slice(0, 4000) : '';
  const isSecret = Boolean(req.body?.isSecret);
  const now = Date.now();
  const list = (db.botEnvVars[bot.id] ??= []);
  const envDoc: BotEnvVarDoc = { id: key, key, value, isSecret, updatedAt: now };
  const idx = list.findIndex((e) => e.id === key);
  if (idx >= 0) {
    list[idx] = envDoc;
  } else {
    list.push(envDoc);
  }
  saveDb();
  res.json({ envVars: list });
});

app.delete('/api/bots/:botId/env/:envId', requireTrustedOrigin, requireAuth, requireBotWorkspaceAccess, (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  const perms = resolveBotPermissions(ctx, bot);
  if (!perms || !perms.canManageEnv) {
    res.status(403).json({ error: 'لا تملك صلاحية حذف متغيرات البيئة.' });
    return;
  }
  db.botEnvVars[bot.id] = (db.botEnvVars[bot.id] || []).filter((e) => e.id !== req.params.envId);
  saveDb();
  res.json({ envVars: db.botEnvVars[bot.id] });
});

app.post('/api/bots/:botId/logs', requireTrustedOrigin, requireAuth, requireBotWorkspaceAccess, (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  const perms = resolveBotPermissions(ctx, bot);
  if (!perms || !perms.canSendCommands) {
    res.status(403).json({ error: 'لا تملك صلاحية إرسال أوامر في الكونسول.' });
    return;
  }
  const level = (['info', 'warn', 'error', 'cmd', 'system'].includes(req.body?.level)
    ? req.body.level
    : 'info') as LogLevel;
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  if (message) {
    appendLogInternal(bot.id, level, message);
    saveDb();
  }
  res.json({ logs: db.botLogs[bot.id] || [] });
});

app.delete('/api/bots/:botId/logs', requireTrustedOrigin, requireAuth, requireBotWorkspaceAccess, (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  const perms = resolveBotPermissions(ctx, bot);
  if (!perms || !perms.canSendCommands) {
    res.status(403).json({ error: 'لا تملك صلاحية مسح سجل الكونسول.' });
    return;
  }
  db.botLogs[bot.id] = [];
  saveDb();
  res.json({ logs: [] });
});

// Bot Collaborators / Developers management (Owner or Admin ONLY)
app.put('/api/bots/:botId/collaborators', requireTrustedOrigin, requireAuth, requireBotWorkspaceAccess, (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  if (!isBotOwnerOrAdmin(ctx, bot)) {
    res.status(403).json({ error: 'فقط مالك البوت أو الإدارة يمكنهم إضافة مطورين.' });
    return;
  }
  const discordId = typeof req.body?.discordId === 'string' ? req.body.discordId.trim() : '';
  const label = typeof req.body?.label === 'string' ? req.body.label.trim().slice(0, 60) : '';
  if (!isValidDiscordSnowflake(discordId)) {
    res.status(400).json({ error: 'آيدي ديسكورد المطور غير صحيح (يجب أن يكون 17 إلى 20 رقماً).' });
    return;
  }
  if (discordId === bot.ownerId) {
    res.status(400).json({ error: 'هذا الآيدي هو مالك البوت بالفعل ويملك جميع الصلاحيات.' });
    return;
  }
  const permissions = sanitizePermissions(req.body?.permissions);
  const list = (bot.collaborators ??= []);
  const idx = list.findIndex((c) => c.discordId === discordId);
  const entry: BotCollaboratorDoc = {
    discordId,
    label: label || 'مطور البوت',
    addedBy: ctx.discordId,
    addedAtMs: idx >= 0 ? list[idx].addedAtMs : Date.now(),
    permissions,
  };
  if (idx >= 0) {
    list[idx] = entry;
  } else {
    list.push(entry);
  }
  bot.updatedAt = Date.now();
  appendLogInternal(bot.id, 'system', `[TEAM] تم إضافة/تحديث المطور ${discordId} على اللوحة.`);
  saveDb();
  res.json({ collaborators: enrichCollaborators(bot) });
});

app.patch('/api/bots/:botId/collaborators/:discordId', requireTrustedOrigin, requireAuth, requireBotWorkspaceAccess, (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  if (!isBotOwnerOrAdmin(ctx, bot)) {
    res.status(403).json({ error: 'فقط مالك البوت أو الإدارة يمكنهم تعديل صلاحيات المطورين.' });
    return;
  }
  const targetId = req.params.discordId.trim();
  const list = bot.collaborators || [];
  const entry = list.find((c) => c.discordId === targetId);
  if (!entry) {
    res.status(404).json({ error: 'المطور غير موجود في قائمة الفريق.' });
    return;
  }
  if (typeof req.body?.label === 'string') entry.label = req.body.label.trim().slice(0, 60) || entry.label;
  if (req.body?.permissions) entry.permissions = sanitizePermissions(req.body.permissions);
  bot.updatedAt = Date.now();
  saveDb();
  res.json({ collaborators: enrichCollaborators(bot) });
});

app.delete('/api/bots/:botId/collaborators/:discordId', requireTrustedOrigin, requireAuth, requireBotWorkspaceAccess, (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  if (!isBotOwnerOrAdmin(ctx, bot)) {
    res.status(403).json({ error: 'فقط مالك البوت أو الإدارة يمكنهم إزالة المطورين.' });
    return;
  }
  const targetId = req.params.discordId.trim();
  bot.collaborators = (bot.collaborators || []).filter((c) => c.discordId !== targetId);
  bot.updatedAt = Date.now();
  appendLogInternal(bot.id, 'system', `[TEAM] تم إزالة المطور ${targetId} من اللوحة.`);
  saveDb();
  res.json({ collaborators: enrichCollaborators(bot) });
});

// Smart Token Scanner across project files (supports nested JSON arrays like config.json bots[].token, .env files, and code)
app.post('/api/bots/:botId/scan-tokens', requireTrustedOrigin, requireAuth, requireBotWorkspaceAccess, (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  const perms = resolveBotPermissions(ctx, bot);
  if (!perms || (!perms.canManageEnv && !perms.canViewConsole && !perms.canEditFiles)) {
    res.status(403).json({ error: 'لا تملك صلاحية فحص ملفات هذا البوت.' });
    return;
  }

  const files = db.botFiles[bot.id] || [];
  const envs = db.botEnvVars[bot.id] || [];
  const detectedTokens = getSafeDetectedTokens(files);
  const validFileTokens = detectedTokens.filter((t) => t.hasValue && !t.isPlaceholder);
  const resolved = resolvePrimaryBotToken(envs, files);

  let syncedToEnv = false;
  if (req.body?.syncPrimaryToEnv === true && perms.canManageEnv && resolved.source === 'file' && resolved.token) {
    const list = db.botEnvVars[bot.id] || [];
    const idx = list.findIndex((e) => e.key === 'DISCORD_TOKEN');
    const entry: BotEnvVarDoc = {
      id: 'DISCORD_TOKEN',
      key: 'DISCORD_TOKEN',
      value: resolved.token,
      isSecret: true,
      updatedAt: Date.now(),
    };
    if (idx >= 0) list[idx] = entry;
    else list.unshift(entry);
    db.botEnvVars[bot.id] = list;
    botGuildsCache.delete(bot.id);
    const sourceDesc = `${resolved.filePath || 'file'}${resolved.label ? ` (${resolved.label})` : resolved.jsonPath ? ` (${resolved.jsonPath})` : ''}`;
    appendLogInternal(bot.id, 'system', `[AUTO-TOKEN] تم ربط التوكن الأساسي تلقائياً من ${sourceDesc} بمتغير DISCORD_TOKEN.`);
    saveDb();
    syncedToEnv = true;
  }

  res.json({
    detectedTokens,
    validFileTokenCount: validFileTokens.length,
    hasToken: Boolean(resolved.token),
    primarySource: resolved.source,
    primaryFilePath: resolved.filePath || null,
    primaryLabel: resolved.label || null,
    primaryJsonPath: resolved.jsonPath || null,
    syncedToEnv,
  });
});

// AI Startup/Runtime Error Diagnosis (Gemini Interactions API, server-side only)
app.post('/api/bots/:botId/ai-diagnose', requireTrustedOrigin, requireAuth, requireBotWorkspaceAccess, async (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  const perms = resolveBotPermissions(ctx, bot);
  if (!perms || (!perms.canViewConsole && !perms.canEditFiles)) {
    res.status(403).json({ error: 'لا تملك صلاحية تحليل أخطاء هذا البوت.' });
    return;
  }
  try {
    const envs = db.botEnvVars[bot.id] || [];
    const files = db.botFiles[bot.id] || [];
    const detectedTokens = getSafeDetectedTokens(files);
    const resolved = resolvePrimaryBotToken(envs, files);
    const hasToken = Boolean(resolved.token);
    const tokenSourceLabel =
      resolved.source === 'env_panel'
        ? `panel .env (${resolved.keyName || 'DISCORD_TOKEN'})`
        : resolved.source === 'file'
          ? `file ${resolved.filePath}${resolved.jsonPath ? ` -> ${resolved.jsonPath}` : ''}${resolved.label ? ` [${resolved.label}]` : ''}`
          : undefined;
    const userNote = typeof req.body?.userNote === 'string' ? req.body.userNote.trim().slice(0, 500) : '';
    const diagnosis = await diagnoseBotIssue({
      botName: bot.name,
      runtime: bot.runtime,
      startCommand: bot.startCommand,
      hasToken,
      tokenSourceLabel,
      envKeys: envs.map((e) => e.key),
      files,
      logs: db.botLogs[bot.id] || [],
      detectedTokens,
      userNote,
      botWorkDir: getSafeBotWorkDir(bot.id),
    });
    if (diagnosis.proposedAction) {
      pendingBotActions.set(bot.id, diagnosis.proposedAction);
      appendLogInternal(
        bot.id,
        'system',
        `[APPROVAL NEEDED] اقترح الذكاء الاصطناعي إجراءً (${diagnosis.proposedAction.titleAr}) — لن يُنفذ قبل موافقتك.`,
      );
      saveDb();
    }
    res.json({
      diagnosis,
      pendingAction: pendingBotActions.get(bot.id) || null,
    });
  } catch (err) {
    console.error('AI diagnose error:', err);
    res.status(502).json({
      error: err instanceof Error ? err.message : 'تعذر الاتصال بخدمة الذكاء الاصطناعي حالياً.',
    });
  }
});

// Interactive Full-Access Approval-Gated AI Chat Engineer
app.get('/api/bots/:botId/ai-chat', requireAuth, requireBotWorkspaceAccess, (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  const perms = resolveBotPermissions(ctx, bot);
  if (!perms || (!perms.canViewConsole && !perms.canEditFiles)) {
    res.status(403).json({ error: 'لا تملك صلاحية استخدام شات الذكاء الاصطناعي لهذا البوت.' });
    return;
  }
  res.json({
    messages: aiChatHistories.get(bot.id) || [],
    pendingAction: pendingBotActions.get(bot.id) || null,
    botWorkDir: getSafeBotWorkDir(bot.id),
  });
});

app.delete('/api/bots/:botId/ai-chat', requireTrustedOrigin, requireAuth, requireBotWorkspaceAccess, (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  const perms = resolveBotPermissions(ctx, bot);
  if (!perms || (!perms.canViewConsole && !perms.canEditFiles)) {
    res.status(403).json({ error: 'لا تملك صلاحية مسح سجل المحادثة.' });
    return;
  }
  aiChatHistories.delete(bot.id);
  res.json({ messages: [] });
});

app.post('/api/bots/:botId/ai-chat', requireTrustedOrigin, requireAuth, requireBotWorkspaceAccess, async (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  const perms = resolveBotPermissions(ctx, bot);
  if (!perms || (!perms.canViewConsole && !perms.canEditFiles)) {
    res.status(403).json({ error: 'لا تملك صلاحية التواصل مع الذكاء الاصطناعي لهذا البوت.' });
    return;
  }
  const rawMessage = typeof req.body?.message === 'string' ? req.body.message.trim().slice(0, 2000) : '';
  const rawImages = Array.isArray(req.body?.images) ? req.body.images : [];
  if (rawImages.length > 4) {
    res.status(400).json({ error: 'يمكنك إرفاق 4 صور كحد أقصى في الرسالة الواحدة.' });
    return;
  }

  const parsedAttachments: AiChatAttachment[] = [];
  const geminiImages: Array<{
    mimeType: AiChatAttachment['mimeType'];
    data: string;
  }> = [];
  const dataUrlRegex = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/;
  for (const item of rawImages) {
    const dataUrl = typeof item?.dataUrl === 'string' ? item.dataUrl.trim() : '';
    const match = dataUrl.match(dataUrlRegex);
    if (!match) {
      res.status(400).json({ error: 'إحدى الصور بصيغة غير مدعومة (المسموح: PNG, JPG, WEBP, GIF).' });
      return;
    }
    const mimeType = match[1] as AiChatAttachment['mimeType'];
    const base64Data = match[2];
    const byteLen = Buffer.byteLength(base64Data, 'base64');
    if (byteLen === 0 || byteLen > 4 * 1024 * 1024) {
      res.status(400).json({ error: 'حجم إحدى الصور يتجاوز الحد المسموح (4MB بعد الضغط).' });
      return;
    }
    const rawName = typeof item?.name === 'string' ? item.name.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 80) : '';
    parsedAttachments.push({
      id: crypto.randomUUID(),
      mimeType,
      dataUrl,
      name: rawName || undefined,
    });
    geminiImages.push({ mimeType, data: base64Data });
  }

  const userMessage =
    rawMessage ||
    (parsedAttachments.length > 0
      ? 'افحص الصورة المرفقة وحدد سبب المشكلة بدقة واقترح الحل المناسب.'
      : '');
  if (!userMessage) {
    res.status(400).json({ error: 'الرسالة فارغة. اكتب سؤالك أو أرفق صورة.' });
    return;
  }

  const historySnapshot = [...(aiChatHistories.get(bot.id) || [])];
  const userMsg: AiChatMessage = {
    id: crypto.randomUUID(),
    role: 'user',
    content: userMessage,
    timestampMs: Date.now(),
    attachments: parsedAttachments.length > 0 ? parsedAttachments : undefined,
  };
  appendAiChatMessage(bot.id, userMsg);

  try {
    const envs = db.botEnvVars[bot.id] || [];
    const files = db.botFiles[bot.id] || [];
    const detectedTokens = getSafeDetectedTokens(files);
    const resolved = resolvePrimaryBotToken(envs, files);
    const tokenSourceLabel =
      resolved.source === 'env_panel'
        ? `panel .env (${resolved.keyName || 'DISCORD_TOKEN'})`
        : resolved.source === 'file'
          ? `file ${resolved.filePath}${resolved.jsonPath ? ` -> ${resolved.jsonPath}` : ''}${resolved.label ? ` [${resolved.label}]` : ''}`
          : undefined;

    const result = await chatWithBotEngineer({
      botName: bot.name,
      botStatus: bot.status,
      runtime: bot.runtime,
      startCommand: bot.startCommand,
      botWorkDir: getSafeBotWorkDir(bot.id),
      hasToken: Boolean(resolved.token),
      tokenSourceLabel,
      envKeys: envs.map((e) => e.key),
      files,
      logs: db.botLogs[bot.id] || [],
      detectedTokens,
      history: historySnapshot,
      userMessage,
      images: geminiImages.length > 0 ? geminiImages : undefined,
    });

    const assistantMsg: AiChatMessage = {
      id: crypto.randomUUID(),
      role: 'assistant',
      content: result.replyAr,
      timestampMs: Date.now(),
      proposedAction: result.proposedAction,
      actionStatus: result.proposedAction ? 'pending' : undefined,
    };
    if (result.proposedAction) {
      pendingBotActions.set(bot.id, result.proposedAction);
      appendLogInternal(
        bot.id,
        'system',
        `[AI CHAT] اقترح الذكاء الاصطناعي إجراءً (${result.proposedAction.titleAr}) — بانتظار موافقتك.`,
      );
      saveDb();
    }
    const messages = appendAiChatMessage(bot.id, assistantMsg);
    res.json({
      messages,
      pendingAction: pendingBotActions.get(bot.id) || null,
      logs: perms.canViewConsole ? db.botLogs[bot.id] || [] : [],
    });
  } catch (err) {
    // Roll back the failed user turn so retries don't duplicate messages or images
    const current = aiChatHistories.get(bot.id);
    if (current) {
      aiChatHistories.set(
        bot.id,
        current.filter((m) => m.id !== userMsg.id),
      );
    }
    console.error('AI chat error:', err);
    res.status(502).json({
      error: err instanceof Error ? err.message : 'تعذر الاتصال بمهندس الذكاء الاصطناعي حالياً.',
    });
  }
});

// Explicit Approval / Rejection endpoints for AI & Smart Recovery actions
app.post('/api/bots/:botId/apply-action', requireTrustedOrigin, requireAuth, requireBotWorkspaceAccess, async (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  const perms = resolveBotPermissions(ctx, bot);
  if (!perms) {
    res.status(403).json({ error: 'غير مصرح بتنفيذ إجراءات على هذا البوت.' });
    return;
  }
  const action = pendingBotActions.get(bot.id);
  if (!action) {
    res.status(404).json({ error: 'لا يوجد إجراء مقترح بانتظار الموافقة حالياً.' });
    return;
  }
  const requestedId = typeof req.body?.actionId === 'string' ? req.body.actionId.trim() : '';
  if (requestedId && requestedId !== action.id) {
    res.status(409).json({ error: 'تغيّر الإجراء المقترح. يرجى مراجعة التفاصيل الجديدة والموافقة عليها.' });
    return;
  }

  // Enforce strict per-action permissions
  if (
    (action.type === 'npm_install_ignore_scripts' ||
      action.type === 'npm_install_force' ||
      action.type === 'install_missing_package' ||
      action.type === 'run_shell_command') &&
    !perms.canManagePackages &&
    !perms.canStart &&
    !perms.canRestart &&
    !perms.canSendCommands
  ) {
    res.status(403).json({ error: 'لا تملك صلاحية إدارة الحزم أو تنفيذ الأوامر لهذا البوت.' });
    return;
  }
  if (action.type === 'apply_code_fix' && !perms.canEditFiles) {
    res.status(403).json({ error: 'لا تملك صلاحية تعديل الملفات لتطبيق هذا الإصلاح.' });
    return;
  }
  if (action.type === 'delete_file' && !perms.canDeleteFiles) {
    res.status(403).json({ error: 'لا تملك صلاحية حذف الملفات.' });
    return;
  }
  if (action.type === 'set_env_var' && !perms.canManageEnv) {
    res.status(403).json({ error: 'لا تملك صلاحية تعديل متغيرات البيئة.' });
    return;
  }
  if (action.type === 'update_start_command' && !perms.canEditSettings) {
    res.status(403).json({ error: 'لا تملك صلاحية تعديل إعدادات التشغيل.' });
    return;
  }
  if (
    (action.type === 'start_bot' && !perms.canStart) ||
    (action.type === 'restart_bot' && !perms.canRestart) ||
    (action.type === 'stop_bot' && !perms.canStop)
  ) {
    res.status(403).json({ error: 'لا تملك صلاحية التحكم في تشغيل/إيقاف البوت.' });
    return;
  }

  pendingBotActions.delete(bot.id);
  updateChatActionStatus(bot.id, action.id, 'approved');
  appendLogInternal(
    bot.id,
    'system',
    `[APPROVED] وافق ${ctx.user.username} على تنفيذ: ${action.titleAr} (${action.commandPreview})`,
  );

  let commandOutput = '';
  let exitCode: number | null = 0;

  try {
    const envs = db.botEnvVars[bot.id] || [];
    const files = db.botFiles[bot.id] || [];
    const resolved = resolvePrimaryBotToken(envs, files);

    if (
      action.type === 'npm_install_ignore_scripts' ||
      action.type === 'npm_install_force' ||
      action.type === 'install_missing_package'
    ) {
      bot.status = 'online';
      bot.pingMs = 0;
      bot.uptimeSeconds = 0;
      bot.lastStartedAtMs = Date.now();
      bot.updatedAt = Date.now();
      const callbacks = createBotProcessCallbacks(bot.id);
      const started = await runApprovedBotAction({
        action,
        bot,
        files,
        envVars: envs,
        resolvedPrimaryToken: resolved.token || undefined,
        ...callbacks,
      });
      commandOutput = `بدأ تنفيذ الأمر في الخلفية: ${started.commandDisplay}\nتابع النتيجة المباشرة في الكونسول، وبعدها سيشتغل البوت تلقائياً أو سيظهر سبب أي خطأ جديد.`;
      updateChatActionStatus(bot.id, action.id, 'succeeded');
    } else if (action.type === 'run_shell_command') {
      const shellCommand = action.payload.shellCommand?.trim() || '';
      if (!isSafeBotShellCommand(shellCommand).ok) {
        throw new Error('الأمر المقترح غير مسموح به لأسباب أمنية.');
      }
      const resCmd = await runApprovedShellCommand({
        botId: bot.id,
        shellCommand,
        files,
        envVars: envs,
        resolvedPrimaryToken: resolved.token || undefined,
        onLog: (lvl, msg) => appendLogInternal(bot.id, lvl, msg),
      });
      commandOutput = resCmd.output || '(الأمر اكتمل بدون مخرجات نصية)';
      exitCode = resCmd.exitCode;
      updateChatActionStatus(bot.id, action.id, resCmd.exitCode === 0 ? 'succeeded' : 'failed');
    } else if (action.type === 'update_start_command') {
      const nextCmd = action.payload.suggestedStartCommand?.trim() || '';
      if (!isSafeStartCommand(nextCmd)) {
        throw new Error('أمر التشغيل المقترح غير صالح لأسباب أمنية.');
      }
      bot.startCommand = nextCmd;
      bot.status = 'online';
      bot.lastStartedAtMs = Date.now();
      bot.updatedAt = Date.now();
      appendLogInternal(bot.id, 'system', `[APPROVED] تم تحديث أمر التشغيل إلى: ${nextCmd}`);
      const launchRes = await launchRealBot(bot);
      if (!launchRes.started) {
        bot.status = 'error';
        exitCode = 1;
        commandOutput = launchRes.error || 'فشل التشغيل بعد تحديث الأمر.';
        updateChatActionStatus(bot.id, action.id, 'failed');
      } else {
        commandOutput = `تم تحديث أمر التشغيل إلى: ${nextCmd} وجاري تشغيل البوت.`;
        updateChatActionStatus(bot.id, action.id, 'succeeded');
      }
    } else if (action.type === 'apply_code_fix') {
      const targetPath = action.payload.targetFilePath?.trim() || '';
      const fixedContent = action.payload.fixedContent || '';
      const pathErr = validateFilePath(targetPath);
      if (pathErr || !fixedContent || fixedContent.includes('<REDACTED_TOKEN:')) {
        throw new Error('الإصلاح البرمجي المقترح غير آمن أو غير صالح.');
      }
      const list = (db.botFiles[bot.id] ??= []);
      const existing = list.find((f) => f.path === targetPath);
      const doc: BotFileDoc = {
        id: existing?.id || sanitizeIdSegment(targetPath),
        path: targetPath,
        language: existing?.language || detectLanguageFromPath(targetPath),
        content: fixedContent,
        sizeBytes: Buffer.byteLength(fixedContent, 'utf8'),
        updatedAt: Date.now(),
      };
      if (existing) {
        const idx = list.findIndex((f) => f.id === existing.id);
        list[idx] = doc;
      } else {
        list.push(doc);
      }
      appendLogInternal(bot.id, 'system', `[APPROVED] تم تطبيق التعديل المقترح على ${targetPath} — جاري إعادة التشغيل...`);
      bot.status = 'online';
      bot.lastStartedAtMs = Date.now();
      bot.updatedAt = Date.now();
      const launchRes = await launchRealBot(bot);
      if (!launchRes.started) {
        bot.status = 'error';
        exitCode = 1;
        commandOutput = `تم حفظ ${targetPath} لكن تعذر التشغيل: ${launchRes.error || ''}`;
        updateChatActionStatus(bot.id, action.id, 'failed');
      } else {
        commandOutput = `تم حفظ ${targetPath} بنجاح وإعادة تشغيل البوت.`;
        updateChatActionStatus(bot.id, action.id, 'succeeded');
      }
    } else if (action.type === 'delete_file') {
      const targetPath = action.payload.targetFilePath?.trim() || '';
      if (validateFilePath(targetPath)) {
        throw new Error('مسار الملف غير صالح.');
      }
      db.botFiles[bot.id] = (db.botFiles[bot.id] || []).filter((f) => f.path !== targetPath);
      appendLogInternal(bot.id, 'system', `[APPROVED] تم حذف الملف ${targetPath}.`);
      commandOutput = `تم حذف الملف ${targetPath} بنجاح.`;
      updateChatActionStatus(bot.id, action.id, 'succeeded');
    } else if (action.type === 'set_env_var') {
      const key = action.payload.envKey?.trim().toUpperCase() || '';
      const err = validateEnvKey(key);
      if (err) throw new Error(err);
      const value = action.payload.envValue || '';
      const list = (db.botEnvVars[bot.id] ??= []);
      const idx = list.findIndex((e) => e.key === key);
      const entry: BotEnvVarDoc = {
        id: key,
        key,
        value,
        isSecret: Boolean(action.payload.envIsSecret),
        updatedAt: Date.now(),
      };
      if (idx >= 0) list[idx] = entry;
      else list.push(entry);
      commandOutput = `تم حفظ المتغير ${key} في .env بنجاح.`;
      updateChatActionStatus(bot.id, action.id, 'succeeded');
    } else if (action.type === 'stop_bot') {
      await stopBotProcess(bot.id);
      bot.status = 'offline';
      bot.pingMs = 0;
      bot.uptimeSeconds = 0;
      bot.updatedAt = Date.now();
      commandOutput = 'تم إيقاف البوت بأمان.';
      updateChatActionStatus(bot.id, action.id, 'succeeded');
    } else if (action.type === 'start_bot' || action.type === 'restart_bot') {
      bot.status = 'online';
      bot.pingMs = 0;
      bot.uptimeSeconds = 0;
      bot.lastStartedAtMs = Date.now();
      bot.updatedAt = Date.now();
      const launchRes = await launchRealBot(bot);
      if (!launchRes.started) {
        bot.status = 'error';
        exitCode = 1;
        commandOutput = launchRes.error || 'تعذر تشغيل البوت.';
        updateChatActionStatus(bot.id, action.id, 'failed');
      } else {
        commandOutput = 'تم بدء تشغيل البوت فعلياً على السيرفر — راقب السجلات المباشرة.';
        updateChatActionStatus(bot.id, action.id, 'succeeded');
      }
    }

    appendAiChatMessage(bot.id, {
      id: crypto.randomUUID(),
      role: 'system',
      content: `نتيجة تنفيذ "${action.titleAr}"`,
      timestampMs: Date.now(),
      commandOutput,
      exitCode,
    });

    saveDb();
    const procInfo = getBotProcessInfo(bot.id);
    const rawEnvs = db.botEnvVars[bot.id] || [];
    const safeEnvs = perms.canManageEnv
      ? rawEnvs
      : rawEnvs.map((e) => ({ ...e, value: e.isSecret ? '' : e.value }));

    res.json({
      ok: true,
      bot: {
        ...bot,
        uptimeSeconds: procInfo.running ? procInfo.uptimeSeconds : 0,
        isShared: bot.ownerId !== ctx.discordId,
        myPermissions: perms,
      },
      files: db.botFiles[bot.id] || [],
      envVars: safeEnvs,
      logs: perms.canViewConsole ? db.botLogs[bot.id] || [] : [],
      pendingAction: pendingBotActions.get(bot.id) || null,
      chatMessages: aiChatHistories.get(bot.id) || [],
      actionResult: { exitCode, output: commandOutput },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'تعذر تنفيذ الإجراء الموافق عليه.';
    updateChatActionStatus(bot.id, action.id, 'failed');
    appendLogInternal(bot.id, 'error', `[APPROVED ERROR] ${msg}`);
    appendAiChatMessage(bot.id, {
      id: crypto.randomUUID(),
      role: 'system',
      content: `فشل تنفيذ "${action.titleAr}": ${msg}`,
      timestampMs: Date.now(),
      exitCode: 1,
      commandOutput: msg,
    });
    bot.status = 'error';
    bot.updatedAt = Date.now();
    saveDb();
    res.status(400).json({ error: msg });
  }
});

app.post('/api/bots/:botId/reject-action', requireTrustedOrigin, requireAuth, requireBotWorkspaceAccess, (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  const perms = resolveBotPermissions(ctx, bot);
  if (!perms) {
    res.status(403).json({ error: 'غير مصرح.' });
    return;
  }
  const action = pendingBotActions.get(bot.id);
  if (action) {
    pendingBotActions.delete(bot.id);
    updateChatActionStatus(bot.id, action.id, 'rejected');
    appendLogInternal(
      bot.id,
      'system',
      `[ACTION REJECTED] رفض ${ctx.user.username} تنفيذ الإجراء المقترح (${action.titleAr}) — لم يتم تغيير أي ملف أو أمر.`,
    );
    appendAiChatMessage(bot.id, {
      id: crypto.randomUUID(),
      role: 'system',
      content: `تم رفض الإجراء "${action.titleAr}" ولم يتم تغيير أي شيء.`,
      timestampMs: Date.now(),
    });
    saveDb();
  }
  res.json({
    ok: true,
    logs: perms.canViewConsole ? db.botLogs[bot.id] || [] : [],
    pendingAction: null,
    chatMessages: aiChatHistories.get(bot.id) || [],
  });
});

// =========================================================================
// 4. ADMIN / STAFF CONTROL PANEL API
//    - Admin access: OWNER (985585138463289344) + added staff IDs
//    - Staff add/remove: OWNER (985585138463289344) ONLY
// =========================================================================

app.get('/api/admin/overview', requireAuth, requireAdmin, (_req, res) => {
  const allUsersMap = new Map<string, DiscordUserProfile>();
  for (const profile of Object.values(db.users)) {
    allUsersMap.set(profile.discordId, profile);
  }
  // Ensure owner & staff & subscribed & banned IDs show up even if they haven't logged in yet
  const referencedIds = new Set<string>([
    OWNER_DISCORD_ID,
    ...db.staff.map((s) => s.discordId),
    ...db.bans.filter((b) => b.active).map((b) => b.discordId),
    ...Object.keys(db.subscriptions),
    ...Object.values(db.bots).map((b) => b.ownerId),
  ]);
  for (const id of referencedIds) {
    if (!allUsersMap.has(id)) {
      allUsersMap.set(id, {
        discordId: id,
        username: id === OWNER_DISCORD_ID ? 'المالك الأساسي' : `user_${id.slice(-4)}`,
        globalName: id === OWNER_DISCORD_ID ? 'المالك الأساسي (لم يسجل دخول بعد)' : `مستخدم ديسكورد (${id})`,
        discriminator: '0',
        avatarHash: null,
        avatarUrl: formatDiscordAvatarUrl(id, null, '0'),
        bannerHash: null,
        bannerUrl: null,
        bannerColor: null,
        accentColor: null,
        email: '',
        verified: false,
        locale: 'ar',
        mfaEnabled: false,
        flags: 0,
        publicFlags: 0,
        premiumType: 0,
        createdAtMs: 0,
        accountCreatedAtMs: getDiscordAccountCreatedAtMs(id),
        firstLoginAtMs: 0,
        lastLoginAtMs: 0,
        loginCount: 0,
      });
    }
  }

  const allBots = Object.values(db.bots)
    .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
    .map((b) => buildBotWithOwner(b));

  const users: AdminUserSummary[] = Array.from(allUsersMap.values())
    .map((profile) => {
      const sub = db.subscriptions[profile.discordId] || null;
      const ban = getBanRecord(profile.discordId);
      const userBots = allBots.filter((b) => b.ownerId === profile.discordId);
      return {
        profile,
        subscription: sub,
        isOwner: isOwnerDiscordId(profile.discordId),
        isAdmin: isStaffOrOwner(profile.discordId, db.staff),
        isBanned: isBannedUser(profile.discordId, db.bans),
        banReason: ban?.reason || null,
        botCount: userBots.length,
        onlineBotCount: userBots.filter((b) => b.status === 'online').length,
      };
    })
    .sort((a, b) => {
      if (a.isOwner !== b.isOwner) return a.isOwner ? -1 : 1;
      if (a.isAdmin !== b.isAdmin) return a.isAdmin ? -1 : 1;
      return b.profile.lastLoginAtMs - a.profile.lastLoginAtMs;
    });

  const enrichedStaff = db.staff.map((s) => {
    const p = db.users[s.discordId];
    return {
      ...s,
      username: p?.username,
      globalName: p?.globalName,
      avatarUrl: p?.avatarUrl || formatDiscordAvatarUrl(s.discordId, null, '0'),
    };
  });

  const enrichedBans = db.bans
    .filter((b) => b.active)
    .sort((a, b) => b.bannedAtMs - a.bannedAtMs)
    .map((b) => {
      const p = db.users[b.discordId];
      return {
        discordId: b.discordId,
        reason: b.reason,
        bannedBy: b.bannedBy,
        bannedAtMs: b.bannedAtMs,
        active: b.active,
        username: p?.username,
        globalName: p?.globalName,
        avatarUrl: p?.avatarUrl || formatDiscordAvatarUrl(b.discordId, null, '0'),
        bannedDeviceCount: b.deviceHashes?.length || 0,
        bannedIpCount: b.ipHashes?.length || 0,
      };
    });

  const requests = [...db.requests].sort(
    (a, b) => (getTimestampMillis(b.createdAt) || 0) - (getTimestampMillis(a.createdAt) || 0),
  );
  const codes = Object.values(db.codes).sort(
    (a, b) => (getTimestampMillis(b.createdAt) || 0) - (getTimestampMillis(a.createdAt) || 0),
  );

  const orderedPlanIds: PlanId[] = ['starter', 'pro', 'enterprise'];
  const response: AdminOverviewResponse = {
    users,
    bots: allBots,
    staff: enrichedStaff,
    bans: enrichedBans,
    requests,
    codes,
    plans: orderedPlanIds.map((id) => db.plans[id] || PLAN_CATALOG[id]),
    stats: {
      totalUsers: users.length,
      activeSubs: users.filter((u) => hasActiveSubRecord(normalizeSubForAccess(u.subscription))).length,
      totalBots: allBots.length,
      onlineBots: allBots.filter((b) => b.status === 'online').length,
      bannedUsers: enrichedBans.length,
      staffCount: enrichedStaff.length + 1,
      pendingRequests: requests.filter((r) => r.status === 'pending').length,
      unusedCodes: codes.filter((c) => !c.isUsed).length,
    },
  };
  res.json(response);
});

// Staff management (OWNER 985585138463289344 ONLY)
app.post('/api/admin/staff', requireTrustedOrigin, requireAuth, requireOwner, (req: AuthedRequest, res) => {
  const discordId = typeof req.body?.discordId === 'string' ? req.body.discordId.trim() : '';
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 140) : '';
  if (!isValidDiscordSnowflake(discordId)) {
    res.status(400).json({ error: 'آيدي ديسكورد غير صحيح (يجب أن يكون 17-20 رقماً).' });
    return;
  }
  if (isOwnerDiscordId(discordId)) {
    res.status(400).json({ error: 'هذا الحساب هو المالك الأساسي بالفعل.' });
    return;
  }
  if (db.staff.some((s) => s.discordId === discordId)) {
    res.status(409).json({ error: 'هذا الآيدي مضاف مسبقاً ضمن الإدارة.' });
    return;
  }
  const entry = {
    discordId,
    note: note || 'عضو إدارة',
    addedBy: req.authCtx!.discordId,
    addedAtMs: Date.now(),
  };
  db.staff.push(entry);
  saveDb();
  res.status(201).json({ staff: entry });
});

app.delete('/api/admin/staff/:discordId', requireTrustedOrigin, requireAuth, requireOwner, (req: AuthedRequest, res) => {
  const targetId = req.params.discordId.trim();
  const check = canRemoveStaff(targetId, req.authCtx!.discordId);
  if (!check.allowed) {
    res.status(403).json({ error: check.reason });
    return;
  }
  db.staff = db.staff.filter((s) => s.discordId !== targetId);
  saveDb();
  res.json({ ok: true });
});

// Subscription management (activate / update / cancel)
app.post('/api/admin/subscriptions', requireTrustedOrigin, requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  const discordId = typeof req.body?.discordId === 'string' ? req.body.discordId.trim() : '';
  if (!isValidDiscordSnowflake(discordId)) {
    res.status(400).json({ error: 'آيدي ديسكورد غير صحيح (يجب أن يكون 17-20 رقماً).' });
    return;
  }
  const planId = (['starter', 'pro', 'enterprise'].includes(req.body?.planId)
    ? req.body.planId
    : 'pro') as PlanId;
  const days = Math.min(3650, Math.max(1, Number(req.body?.durationDays) || 30));
  const spec = db.plans[planId] || PLAN_CATALOG[planId];
  const profile = db.users[discordId];
  const now = Date.now();
  const existing = db.subscriptions[discordId];
  const currentExpiry = getTimestampMillis(existing?.expiresAt) || now;
  const baseMs = req.body?.extend && currentExpiry > now && existing?.status === 'active' ? currentExpiry : now;

  const customBots = Number(req.body?.maxBots);
  const resolvedMaxBots =
    Number.isInteger(customBots) && customBots >= 1 && customBots <= 500 ? customBots : spec.maxBots;
  const allowTemplates = req.body?.allowTemplates === true;

  db.subscriptions[discordId] = {
    userId: discordId,
    userEmail: profile?.email || '',
    displayName: profile?.globalName || profile?.username || `Discord ${discordId}`,
    planId,
    status: 'active',
    maxBots: resolvedMaxBots,
    maxRamMb: spec.maxRamMb,
    maxStorageMb: spec.maxStorageMb,
    allowTemplates,
    activatedByCode: `ADMIN:${req.authCtx!.discordId}`,
    startsAt: now,
    expiresAt: baseMs + days * 86_400_000,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  saveDb();
  res.json({ subscription: db.subscriptions[discordId] });
});

app.post('/api/admin/subscriptions/:discordId/cancel', requireTrustedOrigin, requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  const discordId = req.params.discordId.trim();
  const existing = db.subscriptions[discordId];
  if (!existing) {
    res.status(404).json({ error: 'لا يوجد اشتراك مسجل لهذا الحساب.' });
    return;
  }
  existing.status = 'suspended';
  existing.updatedAt = Date.now();
  void stopAllBotsForUser(discordId, `[ADMIN] تم إيقاف البوت بسبب إلغاء الاشتراك من الإدارة (${req.authCtx!.user.username}).`);
  saveDb();
  res.json({ subscription: existing });
});

// Ban / Unban users (stops all their bots and revokes their sessions!)
app.post('/api/admin/bans', requireTrustedOrigin, requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  const discordId = typeof req.body?.discordId === 'string' ? req.body.discordId.trim() : '';
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 240) : '';
  if (!isValidDiscordSnowflake(discordId)) {
    res.status(400).json({ error: 'آيدي ديسكورد غير صحيح (يجب أن يكون 17-20 رقماً).' });
    return;
  }
  if (isOwnerDiscordId(discordId)) {
    res.status(403).json({ error: 'لا يمكن حظر المالك الأساسي للمنصة.' });
    return;
  }
  if (!req.authCtx!.isOwner && isStaffOrOwner(discordId, db.staff)) {
    res.status(403).json({ error: 'فقط المالك الأساسي يمكنه حظر عضو إدارة.' });
    return;
  }
  // Collect all tracked device & IP hashes for this user (never lock out the banning admin's own active device/IP)
  const adminCtx = getRequestDeviceContext(req);
  const tracked = db.userDevices?.[discordId] || { deviceHashes: [], ipHashes: [] };
  const deviceHashes = tracked.deviceHashes.filter((h) => h && h !== adminCtx.deviceHash);
  const ipHashes = tracked.ipHashes.filter((h) => h && h !== adminCtx.ipHash);

  // Remove old ban entry if exists
  db.bans = db.bans.filter((b) => b.discordId !== discordId);
  const ban = {
    discordId,
    reason: reason || 'حظر من لوحة الإدارة.',
    bannedBy: req.authCtx!.discordId,
    bannedAtMs: Date.now(),
    active: true,
    deviceHashes,
    ipHashes,
  };
  db.bans.push(ban);

  // Immediately suspend subscription, stop all bots, and revoke active sessions
  if (db.subscriptions[discordId]) {
    db.subscriptions[discordId].status = 'suspended';
    db.subscriptions[discordId].updatedAt = Date.now();
  }
  void stopAllBotsForUser(discordId, `[BANNED] تم إيقاف البوت قسرياً بسبب حظر الحساب والجهاز (${ban.reason}).`);
  revokeUserSessions(discordId);
  saveDb();
  res.status(201).json({
    ban: {
      discordId: ban.discordId,
      reason: ban.reason,
      bannedBy: ban.bannedBy,
      bannedAtMs: ban.bannedAtMs,
      active: ban.active,
      bannedDeviceCount: deviceHashes.length,
      bannedIpCount: ipHashes.length,
    },
  });
});

app.delete('/api/admin/bans/:discordId', requireTrustedOrigin, requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  const discordId = req.params.discordId.trim();
  db.bans = db.bans.filter((b) => b.discordId !== discordId);
  saveDb();
  res.json({ ok: true });
});

// Real Discord Bot API Guild Lookup (server-side only, 45s cache, never exposes tokens)
const botGuildsCache = new Map<string, { expiresAt: number; data: AdminBotGuildsInfo }>();

async function fetchDiscordBotGuilds(bot: DiscordBotDoc, force = false): Promise<AdminBotGuildsInfo> {
  const now = Date.now();
  const cached = botGuildsCache.get(bot.id);
  if (!force && cached && cached.expiresAt > now) {
    return cached.data;
  }

  const envs = db.botEnvVars[bot.id] || [];
  const files = db.botFiles[bot.id] || [];
  const resolved = resolvePrimaryBotToken(envs, files);
  const token = resolved.token;
  if (!token) {
    const res: AdminBotGuildsInfo = {
      botId: bot.id,
      status: 'no_token',
      message: 'لا يوجد توكن ديسكورد في .env أو داخل ملفات البوت',
      guildCount: 0,
      guilds: [],
      fetchedAtMs: now,
    };
    botGuildsCache.set(bot.id, { expiresAt: now + 15_000, data: res });
    return res;
  }

  try {
    const headers = {
      Authorization: `Bot ${token}`,
      Accept: 'application/json',
    };

    const [meResp, guildsResp] = await Promise.all([
      fetch('https://discord.com/api/v10/users/@me', { headers }),
      fetch('https://discord.com/api/v10/users/@me/guilds?limit=50', { headers }),
    ]);

    if (!meResp.ok || !guildsResp.ok) {
      const statusCode = !guildsResp.ok ? guildsResp.status : meResp.status;
      const errMsg =
        statusCode === 401
          ? 'توكن البوت غير صالح أو تم إلغاؤه من ديسكورد.'
          : statusCode === 429
            ? 'تم الوصول لحد طلبات ديسكورد مؤقتاً. أعد المحاولة بعد ثوانٍ.'
            : `تعذر جلب السيرفرات من ديسكورد (${statusCode}).`;
      const res: AdminBotGuildsInfo = {
        botId: bot.id,
        status: 'error',
        message: errMsg,
        guildCount: 0,
        guilds: [],
        fetchedAtMs: now,
      };
      botGuildsCache.set(bot.id, { expiresAt: now + 20_000, data: res });
      return res;
    }

    const me = (await meResp.json()) as {
      id: string;
      username: string;
      discriminator?: string;
      avatar?: string | null;
    };
    const rawGuilds = (await guildsResp.json()) as Array<{
      id: string;
      name: string;
      icon?: string | null;
      owner?: boolean;
      permissions?: string;
    }>;

    const guilds: BotGuildSummary[] = await Promise.all(
      rawGuilds.slice(0, 25).map(async (g) => {
        const iconUrl = g.icon
          ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=128`
          : null;
        let inviteUrl: string | null = null;
        try {
          const widgetResp = await fetch(
            `https://discord.com/api/v10/guilds/${g.id}/widget.json`,
          );
          if (widgetResp.ok) {
            const widget = (await widgetResp.json()) as { instant_invite?: string | null };
            if (widget.instant_invite) inviteUrl = widget.instant_invite;
          }
        } catch {
          // ignore widget failure
        }
        if (!inviteUrl) {
          try {
            const invResp = await fetch(`https://discord.com/api/v10/guilds/${g.id}/invites`, {
              headers,
            });
            if (invResp.ok) {
              const invites = (await invResp.json()) as Array<{ code?: string }>;
              if (invites[0]?.code) inviteUrl = `https://discord.gg/${invites[0].code}`;
            }
          } catch {
            // bot may lack MANAGE_GUILD permission
          }
        }
        return {
          id: g.id,
          name: g.name,
          iconUrl,
          isOwner: Boolean(g.owner),
          channelUrl: `https://discord.com/channels/${g.id}`,
          inviteUrl,
        };
      }),
    );

    const botInviteUrl = `https://discord.com/oauth2/authorize?client_id=${me.id}&scope=bot+applications.commands&permissions=8`;
    const res: AdminBotGuildsInfo = {
      botId: bot.id,
      status: 'ok',
      botAvatarUrl: formatDiscordAvatarUrl(me.id, me.avatar, me.discriminator),
      botTag: me.discriminator && me.discriminator !== '0' ? `${me.username}#${me.discriminator}` : me.username,
      botInviteUrl,
      guildCount: rawGuilds.length,
      guilds,
      fetchedAtMs: now,
    };
    bot.guildCount = rawGuilds.length;
    botGuildsCache.set(bot.id, { expiresAt: now + 45_000, data: res });
    return res;
  } catch {
    const res: AdminBotGuildsInfo = {
      botId: bot.id,
      status: 'error',
      message: 'تعذر الاتصال بخوادم ديسكورد الآن.',
      guildCount: 0,
      guilds: [],
      fetchedAtMs: now,
    };
    return res;
  }
}

// Admin control over ANY client's bot
app.get('/api/admin/bots/guilds', requireAuth, requireAdmin, async (req, res) => {
  const force = req.query['force'] === '1';
  const onlyOnline = req.query['onlineOnly'] === '1';
  const targetBots = Object.values(db.bots).filter((b) =>
    onlyOnline ? b.status === 'online' : true,
  );
  const results = await Promise.all(
    targetBots.map((b) => fetchDiscordBotGuilds(b, force)),
  );
  const map: Record<string, AdminBotGuildsInfo> = {};
  for (const info of results) {
    map[info.botId] = info;
  }
  saveDb();
  res.json({ guildsByBotId: map });
});

app.get('/api/admin/bots/:botId/guilds', requireAuth, requireAdmin, async (req, res) => {
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  const force = req.query['force'] === '1';
  const info = await fetchDiscordBotGuilds(bot, force);
  saveDb();
  res.json({ info });
});

app.get('/api/admin/bots/:botId/inspect', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  const envs = db.botEnvVars[bot.id] || [];
  const inspect: AdminBotInspectResponse = {
    bot: buildBotWithOwner(bot),
    files: db.botFiles[bot.id] || [],
    envVars: envs.map((e) => ({
      id: e.id,
      key: e.key,
      maskedValue: maskSecretValue(e.value, e.isSecret),
      isSecret: e.isSecret,
      hasValue: Boolean(e.value.trim()),
    })),
    logs: db.botLogs[bot.id] || [],
  };
  res.json(inspect);
});

app.post('/api/admin/bots/:botId/power', requireTrustedOrigin, requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  const action = req.body?.action as 'start' | 'stop' | 'restart';
  const now = Date.now();
  if (action === 'stop') {
    bot.status = 'offline';
    bot.pingMs = 0;
    bot.uptimeSeconds = 0;
    appendLogInternal(bot.id, 'system', `[ADMIN STOP] تم إيقاف البوت من قبل الإدارة (${req.authCtx!.user.username}).`);
  } else if (action === 'restart') {
    bot.status = 'online';
    bot.pingMs = 31;
    bot.uptimeSeconds = 1;
    bot.lastStartedAtMs = now;
    appendLogInternal(bot.id, 'system', `[ADMIN RESTART] تمت إعادة تشغيل البوت من قبل الإدارة (${req.authCtx!.user.username}).`);
  } else {
    bot.status = 'online';
    bot.pingMs = 31;
    bot.uptimeSeconds = Math.max(1, bot.uptimeSeconds || 1);
    bot.lastStartedAtMs = now;
    appendLogInternal(bot.id, 'system', `[ADMIN START] تم تشغيل البوت من قبل الإدارة (${req.authCtx!.user.username}).`);
  }
  bot.updatedAt = now;
  saveDb();
  res.json({ bot: buildBotWithOwner(bot) });
});

app.delete('/api/admin/bots/:botId', requireTrustedOrigin, requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  const bot = db.bots[req.params.botId];
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  delete db.bots[bot.id];
  delete db.botFiles[bot.id];
  delete db.botEnvVars[bot.id];
  delete db.botLogs[bot.id];
  saveDb();
  res.json({ ok: true });
});

// Requests & Activation Codes
app.post('/api/admin/requests/:requestId/review', requireTrustedOrigin, requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  const entry = db.requests.find((r) => r.id === req.params.requestId);
  if (!entry) {
    res.status(404).json({ error: 'الطلب غير موجود.' });
    return;
  }
  const decision = req.body?.decision === 'approved' ? 'approved' : 'rejected';
  const adminNote = typeof req.body?.adminNote === 'string' ? req.body.adminNote.trim().slice(0, 300) : '';
  const now = Date.now();
  entry.status = decision;
  entry.adminNote = adminNote;
  entry.updatedAt = now;

  if (decision === 'approved') {
    const days = entry.billingCycle === 'yearly' ? 365 : entry.billingCycle === 'quarterly' ? 90 : 30;
    const spec = db.plans[entry.planId] || PLAN_CATALOG[entry.planId];
    const existing = db.subscriptions[entry.userId];
    const baseMs =
      existing && existing.status === 'active' && (getTimestampMillis(existing.expiresAt) || 0) > now
        ? (getTimestampMillis(existing.expiresAt) || now)
        : now;
    db.subscriptions[entry.userId] = {
      userId: entry.userId,
      userEmail: entry.userEmail,
      displayName: entry.displayName,
      planId: entry.planId,
      status: 'active',
      maxBots: spec.maxBots,
      maxRamMb: spec.maxRamMb,
      maxStorageMb: spec.maxStorageMb,
      activatedByCode: `REQ:${entry.id.slice(0, 8)}`,
      startsAt: now,
      expiresAt: baseMs + days * 86_400_000,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
  }
  saveDb();
  res.json({ request: entry });
});

app.post('/api/admin/codes', requireTrustedOrigin, requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  const planId = (['starter', 'pro', 'enterprise'].includes(req.body?.planId)
    ? req.body.planId
    : 'pro') as PlanId;
  const spec = db.plans[planId] || PLAN_CATALOG[planId];
  const durationDays = Math.min(3650, Math.max(1, Number(req.body?.durationDays) || 30));
  const rawBots = Number(req.body?.maxBots);
  const maxBots =
    Number.isInteger(rawBots) && rawBots >= 1 && rawBots <= 500 ? rawBots : spec.maxBots;
  const allowTemplates = req.body?.allowTemplates === true;
  const rawQty = Number(req.body?.quantity);
  const quantity = Number.isInteger(rawQty) ? Math.min(50, Math.max(1, rawQty)) : 1;
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 140) : '';
  const now = Date.now();

  const createdCodes = [];
  for (let i = 0; i < quantity; i += 1) {
    let code = generateActivationCode(planId);
    while (db.codes[code]) {
      code = generateActivationCode(planId);
    }
    const entry = {
      code,
      planId,
      durationDays,
      maxBots,
      allowTemplates,
      isUsed: false,
      usedBy: '',
      usedByEmail: '',
      createdBy: req.authCtx!.discordId,
      note,
      createdAt: now + i,
      updatedAt: now + i,
    };
    db.codes[code] = entry;
    createdCodes.push(entry);
  }
  saveDb();
  res.status(201).json({ code: createdCodes[0], codes: createdCodes });
});

app.delete('/api/admin/codes/:code', requireTrustedOrigin, requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  const clean = normalizeActivationCode(req.params.code);
  delete db.codes[clean];
  saveDb();
  res.json({ ok: true });
});

app.put('/api/admin/plans/:planId', requireTrustedOrigin, requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  const planId = req.params.planId as PlanId;
  if (!['starter', 'pro', 'enterprise'].includes(planId)) {
    res.status(400).json({ error: 'معرّف الباقة غير صحيح.' });
    return;
  }
  const current = db.plans[planId] || PLAN_CATALOG[planId];
  const nameAr = typeof req.body?.nameAr === 'string' ? req.body.nameAr.trim().slice(0, 60) : current.nameAr;
  const audienceAr =
    typeof req.body?.audienceAr === 'string' ? req.body.audienceAr.trim().slice(0, 140) : current.audienceAr;
  const backupFrequencyAr =
    typeof req.body?.backupFrequencyAr === 'string'
      ? req.body.backupFrequencyAr.trim().slice(0, 60)
      : current.backupFrequencyAr;
  const supportLevelAr =
    typeof req.body?.supportLevelAr === 'string'
      ? req.body.supportLevelAr.trim().slice(0, 60)
      : current.supportLevelAr;
  const priceMonthlyUsd = Number(req.body?.priceMonthlyUsd);
  const priceYearlyUsd = Number(req.body?.priceYearlyUsd);
  const maxBots = Number(req.body?.maxBots);

  if (!nameAr) {
    res.status(400).json({ error: 'اسم الباقة مطلوب.' });
    return;
  }
  if (!Number.isFinite(priceMonthlyUsd) || priceMonthlyUsd < 0 || priceMonthlyUsd > 10000) {
    res.status(400).json({ error: 'السعر الشهري غير صحيح.' });
    return;
  }
  if (!Number.isFinite(priceYearlyUsd) || priceYearlyUsd < 0 || priceYearlyUsd > 100000) {
    res.status(400).json({ error: 'السعر السنوي غير صحيح.' });
    return;
  }
  if (!Number.isInteger(maxBots) || maxBots < 1 || maxBots > 500) {
    res.status(400).json({ error: 'عدد البوتات يجب أن يكون عدداً صحيحاً بين 1 و 500.' });
    return;
  }

  db.plans[planId] = {
    ...current,
    id: planId,
    nameAr,
    audienceAr,
    priceMonthlyUsd: Math.round(priceMonthlyUsd * 100) / 100,
    priceYearlyUsd: Math.round(priceYearlyUsd * 100) / 100,
    maxBots,
    backupFrequencyAr: backupFrequencyAr || current.backupFrequencyAr,
    supportLevelAr: supportLevelAr || current.supportLevelAr,
  };
  saveDb();
  const ordered: PlanId[] = ['starter', 'pro', 'enterprise'];
  res.json({ plan: db.plans[planId], plans: ordered.map((id) => db.plans[id]) });
});

// ================= AUTOMATED BILLING, CHECKOUT, INVOICES & AUTO-EXPIRY =================

function getInvoiceAbsoluteUrl(invoiceId: string): string {
  const token = createInvoiceAccessToken(invoiceId);
  return `${getAppUrl()}/api/invoices/${encodeURIComponent(invoiceId)}?t=${token}`;
}

function createBillingInvoiceRecord(params: {
  userId: string;
  planId: PlanId;
  previousPlanId?: PlanId;
  billingCycle: BillingCycle;
  type: 'new' | 'renew' | 'upgrade';
  usdAmount: number;
  creditUsd?: number;
  durationDays: number;
}): BillingInvoiceDoc {
  const currency = getPaymentCurrency();
  const { displayAmount, amountCents } = convertUsdToBillingAmount(params.usdAmount, currency);
  const creditApplied = params.creditUsd
    ? convertUsdToBillingAmount(params.creditUsd, currency).displayAmount
    : 0;
  const user = db.users[params.userId];
  const id = crypto.randomUUID();
  const provider = getConfiguredPaymentProvider();
  const invoice: BillingInvoiceDoc = {
    id,
    orderNumber: generateOrderNumber(),
    userId: params.userId,
    userDisplayName: user?.globalName || user?.username || params.userId,
    userUsername: user?.username || params.userId,
    planId: params.planId,
    previousPlanId: params.previousPlanId,
    billingCycle: params.billingCycle,
    durationDays: params.durationDays,
    type: params.type,
    currency,
    amountCents,
    displayAmount,
    creditApplied,
    status: 'pending',
    provider: provider || 'manual',
    invoiceUrl: getInvoiceAbsoluteUrl(id),
    createdAtMs: Date.now(),
  };
  if (!db.invoices) db.invoices = {};
  db.invoices[id] = invoice;
  return invoice;
}

async function fulfillPaidInvoice(invoice: BillingInvoiceDoc): Promise<SubscriptionDoc> {
  if (invoice.status === 'paid' && db.subscriptions[invoice.userId]) {
    return db.subscriptions[invoice.userId];
  }
  const now = Date.now();
  const plan = db.plans[invoice.planId] || PLAN_CATALOG.starter;
  const existing = db.subscriptions[invoice.userId];
  const currentExpiresMs = existing ? getTimestampMillis(existing.expiresAt) || 0 : 0;

  let newExpiresMs: number;
  if (invoice.type === 'upgrade' && existing && currentExpiresMs > now) {
    // Keep existing remaining expiry date when upgrading for the price difference
    newExpiresMs = currentExpiresMs;
  } else {
    const baseMs = currentExpiresMs > now ? currentExpiresMs : now;
    newExpiresMs = baseMs + invoice.durationDays * 24 * 60 * 60 * 1000;
  }

  const user = db.users[invoice.userId];
  const updatedSub: SubscriptionDoc = {
    userId: invoice.userId,
    userEmail: user?.email || existing?.userEmail || '',
    displayName: user?.globalName || user?.username || existing?.displayName || invoice.userId,
    planId: plan.id,
    status: 'active',
    maxBots: plan.maxBots,
    maxRamMb: plan.maxRamMb,
    maxStorageMb: plan.maxStorageMb,
    allowTemplates: existing?.allowTemplates ?? true,
    activatedByCode: `ORDER:${invoice.orderNumber}`,
    startsAt: existing && currentExpiresMs > now ? existing.startsAt || now : now,
    expiresAt: newExpiresMs,
    lastOrderNumber: invoice.orderNumber,
    lastInvoiceId: invoice.id,
    reminder3dSentForExpiresAt: undefined,
    expiredDmSentForExpiresAt: undefined,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  db.subscriptions[invoice.userId] = updatedSub;

  invoice.status = 'paid';
  invoice.paidAtMs = now;
  invoice.targetExpiresAtMs = newExpiresMs;
  saveDb();

  const dmRes = await sendSubscriptionActivatedDm({
    invoice,
    planNameAr: plan.nameAr,
    invoiceAbsoluteUrl: getInvoiceAbsoluteUrl(invoice.id),
    expiresAtMs: newExpiresMs,
  });
  if (dmRes.sent) {
    invoice.dmSentAtMs = Date.now();
    saveDb();
  }
  return updatedSub;
}

function buildUpgradeOptions(sub: SubscriptionDoc | null): BillingStatusResponse['upgradeOptions'] {
  if (!sub || !isSubscriptionActive(sub)) return [];
  const currentRank = getPlanTierRank(sub.planId);
  const currentPlan = db.plans[sub.planId] || PLAN_CATALOG.starter;
  const currency = getPaymentCurrency();
  const ordered: PlanId[] = ['starter', 'pro', 'enterprise'];
  return ordered
    .filter((id) => getPlanTierRank(id) > currentRank)
    .map((id) => {
      const targetPlan = db.plans[id];
      const diff = calculateUpgradeDiff(sub, currentPlan, targetPlan);
      const fullConv = convertUsdToBillingAmount(diff.fullPrice, currency).displayAmount;
      const creditConv = diff.creditApplied > 0 ? convertUsdToBillingAmount(diff.creditApplied, currency).displayAmount : 0;
      const payConv = convertUsdToBillingAmount(diff.payAmount, currency).displayAmount;
      return {
        planId: id,
        nameAr: targetPlan.nameAr,
        fullPrice: fullConv,
        creditApplied: creditConv,
        payAmount: payConv,
        currency,
        maxBots: targetPlan.maxBots,
        maxRamMb: targetPlan.maxRamMb,
      };
    });
}

app.get('/api/billing/me', requireAuth, (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const sub = db.subscriptions[ctx.discordId] || null;
  const invoices = Object.values(db.invoices || {})
    .filter((inv) => inv.userId === ctx.discordId)
    .sort((a, b) => b.createdAtMs - a.createdAtMs)
    .slice(0, 40)
    .map((inv) => ({ ...inv, invoiceUrl: getInvoiceAbsoluteUrl(inv.id) }));

  const payload: BillingStatusResponse = {
    gatewayConfigured: Boolean(getConfiguredPaymentProvider()),
    gatewayProvider: getConfiguredPaymentProvider(),
    currency: getPaymentCurrency(),
    dmConfigured: isDiscordDmConfigured(),
    subscription: sub,
    remainingDays: getRemainingDays(sub),
    upgradeOptions: buildUpgradeOptions(sub),
    invoices,
  };
  res.json(payload);
});

app.post('/api/billing/checkout', requireTrustedOrigin, requireAuth, async (req: AuthedRequest, res) => {
  const ctx = req.authCtx!;
  const rawPlanId = String(req.body?.planId || 'starter') as PlanId;
  if (!['starter', 'pro', 'enterprise'].includes(rawPlanId)) {
    res.status(400).json({ error: 'الباقة المختارة غير صالحة.' });
    return;
  }
  const billingCycle: BillingCycle = ['monthly', 'quarterly', 'yearly'].includes(req.body?.billingCycle)
    ? req.body.billingCycle
    : 'monthly';
  const reqType: 'new' | 'renew' | 'upgrade' =
    req.body?.type === 'renew' || req.body?.type === 'upgrade' ? req.body.type : 'new';

  const currentSub = db.subscriptions[ctx.discordId] || null;
  const targetPlan = db.plans[rawPlanId];
  let usdAmount = getCyclePrice(targetPlan, billingCycle);
  let creditUsd = 0;
  let durationDays = getDurationDaysForCycle(billingCycle);
  let finalType: 'new' | 'renew' | 'upgrade' = reqType;
  let previousPlanId: PlanId | undefined;

  if (reqType === 'upgrade') {
    if (!currentSub || !isSubscriptionActive(currentSub)) {
      res.status(400).json({ error: 'لا يوجد اشتراك نشط للترقية. اختر باقة جديدة بدلاً من ذلك.' });
      return;
    }
    if (getPlanTierRank(rawPlanId) <= getPlanTierRank(currentSub.planId)) {
      res.status(400).json({ error: 'يمكنك الترقية فقط إلى باقة أعلى من باقتك الحالية.' });
      return;
    }
    const currentPlan = db.plans[currentSub.planId] || PLAN_CATALOG.starter;
    const diff = calculateUpgradeDiff(currentSub, currentPlan, targetPlan);
    usdAmount = diff.payAmount;
    creditUsd = diff.creditApplied;
    durationDays = diff.remainingDays;
    previousPlanId = currentSub.planId;
  } else if (currentSub && isSubscriptionActive(currentSub) && currentSub.planId === rawPlanId) {
    finalType = 'renew';
  }

  const invoice = createBillingInvoiceRecord({
    userId: ctx.discordId,
    planId: rawPlanId,
    previousPlanId,
    billingCycle,
    type: finalType,
    usdAmount,
    creditUsd,
    durationDays,
  });

  const description =
    finalType === 'upgrade'
      ? `Q1 Host - ترقية إلى باقة ${targetPlan.nameAr} (${invoice.orderNumber})`
      : finalType === 'renew'
        ? `Q1 Host - تجديد باقة ${targetPlan.nameAr} (${durationDays} يوم) - ${invoice.orderNumber}`
        : `Q1 Host - اشتراك باقة ${targetPlan.nameAr} (${durationDays} يوم) - ${invoice.orderNumber}`;

  try {
    const checkout = await createProviderCheckout({
      invoice,
      description,
      appUrl: getAppUrl(),
    });
    if (checkout) {
      invoice.provider = checkout.provider;
      invoice.providerPaymentId = checkout.providerPaymentId;
      invoice.checkoutUrl = checkout.checkoutUrl;
    }
    saveDb();
    res.status(201).json({
      invoice: { ...invoice, invoiceUrl: getInvoiceAbsoluteUrl(invoice.id) },
      checkoutUrl: invoice.checkoutUrl || null,
      invoiceUrl: getInvoiceAbsoluteUrl(invoice.id),
      gatewayConfigured: Boolean(checkout),
    });
  } catch (err) {
    invoice.status = 'failed';
    saveDb();
    res.status(502).json({
      error: err instanceof Error ? err.message : 'تعذر إنشاء رابط الدفع من بوابة المتجر.',
    });
  }
});

// Printable standalone invoice page (ownership checked OR signed DM token)
app.get('/api/invoices/:invoiceId', (req, res) => {
  const invoice = (db.invoices || {})[req.params.invoiceId];
  if (!invoice) {
    res.status(404).type('html').send('<!doctype html><html lang="ar" dir="rtl"><body style="background:#070A0F;color:#fff;font-family:sans-serif;text-align:center;padding:60px;"><h1>الفاتورة غير موجودة</h1></body></html>');
    return;
  }
  const token = typeof req.query.t === 'string' ? req.query.t : undefined;
  const hasValidToken = verifyInvoiceAccessToken(invoice.id, token);
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getSession(sid);
  const isOwnerOrAdmin =
    Boolean(session) &&
    (session!.discordId === invoice.userId || isStaffOrOwner(session!.discordId, db.staff));

  if (!hasValidToken && !isOwnerOrAdmin) {
    res.status(403).type('html').send('<!doctype html><html lang="ar" dir="rtl"><body style="background:#070A0F;color:#fff;font-family:sans-serif;text-align:center;padding:60px;"><h1>غير مصرح بعرض هذه الفاتورة</h1></body></html>');
    return;
  }

  const plan = db.plans[invoice.planId] || PLAN_CATALOG.starter;
  const prevPlan = invoice.previousPlanId ? db.plans[invoice.previousPlanId] : undefined;
  res.setHeader('Cache-Control', 'no-store');
  res.type('html').send(
    renderInvoiceHtml({
      invoice,
      planNameAr: plan.nameAr,
      previousPlanNameAr: prevPlan?.nameAr,
      planSpec: plan,
      appUrl: getAppUrl(),
    }),
  );
});

// Browser return handler after payment checkout — re-verifies directly with provider API
app.get('/api/payments/verify', async (req, res) => {
  const invoiceId = typeof req.query.invoice === 'string' ? req.query.invoice : '';
  const token = typeof req.query.t === 'string' ? req.query.t : undefined;
  const invoice = (db.invoices || {})[invoiceId];
  if (!invoice || !verifyInvoiceAccessToken(invoice.id, token)) {
    res.redirect(`${getAppUrl()}/?billing=invalid`);
    return;
  }
  if (invoice.status === 'paid') {
    res.redirect(`${getAppUrl()}/?billing=paid&order=${encodeURIComponent(invoice.orderNumber)}`);
    return;
  }
  try {
    const confirmed = await verifyProviderInvoicePaid(invoice);
    if (confirmed) {
      await fulfillPaidInvoice(invoice);
      res.redirect(`${getAppUrl()}/?billing=paid&order=${encodeURIComponent(invoice.orderNumber)}`);
      return;
    }
  } catch (err) {
    console.error('Payment verify error:', err);
  }
  res.redirect(`${getAppUrl()}/?billing=pending&order=${encodeURIComponent(invoice.orderNumber)}`);
});

// Payment provider webhook (strictly authenticated with webhook secret / Stripe HMAC)
app.post('/api/payments/webhook', async (req: Request & { rawBody?: Buffer }, res) => {
  const webhookSecret = process.env['PAYMENT_WEBHOOK_SECRET']?.trim();
  const provider = getConfiguredPaymentProvider();
  if (!webhookSecret) {
    res.status(503).json({ error: 'PAYMENT_WEBHOOK_SECRET not configured.' });
    return;
  }

  let invoiceId = '';
  if (provider === 'stripe' || req.headers['stripe-signature']) {
    const sig = typeof req.headers['stripe-signature'] === 'string' ? req.headers['stripe-signature'] : undefined;
    if (!req.rawBody || !verifyStripeWebhookSignature(req.rawBody, sig, webhookSecret)) {
      res.status(401).json({ error: 'Invalid webhook signature.' });
      return;
    }
    invoiceId = String(req.body?.data?.object?.metadata?.invoice_id || req.body?.data?.object?.client_reference_id || '');
  } else {
    const incomingSecret =
      typeof req.body?.secret_token === 'string'
        ? req.body.secret_token
        : typeof req.headers['x-webhook-secret'] === 'string'
          ? req.headers['x-webhook-secret']
          : '';
    if (!verifySimpleSecretToken(incomingSecret, webhookSecret)) {
      res.status(401).json({ error: 'Invalid webhook secret.' });
      return;
    }
    invoiceId = String(req.body?.data?.metadata?.invoice_id || req.body?.metadata?.invoice_id || '');
  }

  const invoice = (db.invoices || {})[invoiceId];
  if (!invoice) {
    res.json({ received: true });
    return;
  }

  try {
    const confirmed = await verifyProviderInvoicePaid(invoice);
    if (confirmed) {
      await fulfillPaidInvoice(invoice);
    }
  } catch (err) {
    console.error('Webhook fulfillment error:', err);
  }
  res.json({ received: true });
});

// Admin list & manual mark-paid (for bank transfer / external Salla/Zid store orders)
app.get('/api/admin/invoices', requireAuth, requireAdmin, (_req, res) => {
  const invoices = Object.values(db.invoices || {})
    .sort((a, b) => b.createdAtMs - a.createdAtMs)
    .slice(0, 100)
    .map((inv) => ({ ...inv, invoiceUrl: getInvoiceAbsoluteUrl(inv.id) }));
  res.json({ invoices });
});

app.post('/api/admin/invoices/:invoiceId/mark-paid', requireTrustedOrigin, requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
  const invoice = (db.invoices || {})[req.params.invoiceId];
  if (!invoice) {
    res.status(404).json({ error: 'الفاتورة غير موجودة.' });
    return;
  }
  invoice.provider = invoice.provider || 'manual';
  const sub = await fulfillPaidInvoice(invoice);
  res.json({
    ok: true,
    invoice: { ...invoice, invoiceUrl: getInvoiceAbsoluteUrl(invoice.id) },
    subscription: sub,
  });
});

// Automated 3-day expiry reminder DM + auto-stop bots when subscription expires
let billingSweepRunning = false;
async function runSubscriptionBillingSweep() {
  if (billingSweepRunning) return;
  billingSweepRunning = true;
  try {
    const now = Date.now();
    const threeDaysMs = 3 * 24 * 60 * 60 * 1000;
    let changed = false;

    for (const [userId, sub] of Object.entries(db.subscriptions)) {
      if (isOwnerDiscordId(userId)) continue;
      if (sub.status !== 'active') continue;
      const expiresMs = getTimestampMillis(sub.expiresAt);
      if (!expiresMs) continue;
      const plan = db.plans[sub.planId] || PLAN_CATALOG.starter;

      // 1) Expired: mark expired, actually kill every running bot process, send DM with renewal invoice
      if (expiresMs <= now) {
        sub.status = 'expired';
        sub.updatedAt = now;
        changed = true;
        await stopAllBotsForUser(
          userId,
          `[EXPIRED] تم إيقاف البوت تلقائياً بسبب انتهاء مدة الاشتراك (${plan.nameAr}). يرجى السداد لإعادة التشغيل.`,
        );
        if (sub.expiredDmSentForExpiresAt !== expiresMs) {
          let renewalInv = Object.values(db.invoices || {}).find(
            (i) => i.userId === userId && i.planId === sub.planId && i.type === 'renew' && i.status === 'pending',
          );
          if (!renewalInv) {
            renewalInv = createBillingInvoiceRecord({
              userId,
              planId: sub.planId,
              billingCycle: 'monthly',
              type: 'renew',
              usdAmount: getCyclePrice(plan, 'monthly'),
              durationDays: 30,
            });
            try {
              const checkout = await createProviderCheckout({
                invoice: renewalInv,
                description: `Q1 Host - تجديد باقة ${plan.nameAr} (${renewalInv.orderNumber})`,
                appUrl: getAppUrl(),
              });
              if (checkout) {
                renewalInv.provider = checkout.provider;
                renewalInv.providerPaymentId = checkout.providerPaymentId;
                renewalInv.checkoutUrl = checkout.checkoutUrl;
              }
            } catch {
              // Fall back to printable invoice link
            }
          }
          await sendSubscriptionExpiredDm({
            discordUserId: userId,
            planNameAr: plan.nameAr,
            invoice: renewalInv,
            paymentOrInvoiceUrl: renewalInv.checkoutUrl || getInvoiceAbsoluteUrl(renewalInv.id),
          });
          sub.expiredDmSentForExpiresAt = expiresMs;
        }
        continue;
      }

      // 2) <= 3 days left: create renewal invoice + send Discord DM reminder once per cycle
      if (expiresMs - now <= threeDaysMs && sub.reminder3dSentForExpiresAt !== expiresMs) {
        const remainingDays = Math.max(1, Math.ceil((expiresMs - now) / (24 * 60 * 60 * 1000)));
        let renewalInv = Object.values(db.invoices || {}).find(
          (i) => i.userId === userId && i.planId === sub.planId && i.type === 'renew' && i.status === 'pending',
        );
        if (!renewalInv) {
          renewalInv = createBillingInvoiceRecord({
            userId,
            planId: sub.planId,
            billingCycle: 'monthly',
            type: 'renew',
            usdAmount: getCyclePrice(plan, 'monthly'),
            durationDays: 30,
          });
          try {
            const checkout = await createProviderCheckout({
              invoice: renewalInv,
              description: `Q1 Host - تجديد باقة ${plan.nameAr} (${renewalInv.orderNumber})`,
              appUrl: getAppUrl(),
            });
            if (checkout) {
              renewalInv.provider = checkout.provider;
              renewalInv.providerPaymentId = checkout.providerPaymentId;
              renewalInv.checkoutUrl = checkout.checkoutUrl;
            }
          } catch {
            // Fall back to printable invoice link
          }
        }
        await sendExpiryReminderDm({
          discordUserId: userId,
          planNameAr: plan.nameAr,
          remainingDays,
          invoice: renewalInv,
          paymentOrInvoiceUrl: renewalInv.checkoutUrl || getInvoiceAbsoluteUrl(renewalInv.id),
          expiresAtMs: expiresMs,
        });
        sub.reminder3dSentForExpiresAt = expiresMs;
        changed = true;
      }
    }

    if (changed) saveDb();
  } finally {
    billingSweepRunning = false;
  }
}

// JSON error fallback for API routes
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'المسار غير موجود.' });
});

// Mount Vite in dev or serve dist/ in production on port 3000
async function startServer() {
  const port = Number(process.env['PORT'] || 3000);
  if (process.env['NODE_ENV'] !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve('dist');
    app.use(express.static(distPath));
    app.get(/.*/, (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Q1 Host full-stack server listening on http://0.0.0.0:${port}`);
    setTimeout(() => void runSubscriptionBillingSweep(), 15_000);
    setInterval(() => void runSubscriptionBillingSweep(), 10 * 60 * 1000);
  });
}

const handleShutdown = () => {
  void stopAllBotProcesses().finally(() => {
    saveDb();
    process.exit(0);
  });
};
process.on('SIGINT', handleShutdown);
process.on('SIGTERM', handleShutdown);

startServer();
