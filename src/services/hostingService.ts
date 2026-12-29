import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type {
  ActivationCodeDoc,
  BillingCycle,
  BotEnvVarDoc,
  BotFileDoc,
  BotLogDoc,
  BotRuntime,
  BotStatus,
  BotTemplate,
  DiscordBotDoc,
  FileLanguage,
  LogLevel,
  PlanId,
  RequestType,
  SubscriptionDoc,
  SubscriptionRequestDoc,
  SubscriptionStatus,
} from '../types/hosting';
import {
  ADMIN_EMAIL,
  detectLanguageFromPath,
  generateActivationCode,
  getDefaultStartCommand,
  getDurationDaysForCycle,
  getPlanLimits,
  getStarterFiles,
  getTimestampMillis,
  isValidActivationCodeFormat,
  normalizeActivationCode,
  sanitizeIdSegment,
} from '../utils/hostingLogic';

export function isUserAdmin(user: User | null | undefined): boolean {
  if (!user) return false;
  return Boolean(user.emailVerified && user.email?.toLowerCase() === ADMIN_EMAIL);
}

export async function ensureUserProfile(user: User): Promise<void> {
  const path = `users/${user.uid}`;
  try {
    const ref = doc(db, 'users', user.uid);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        displayName: (user.displayName || 'مستخدم مدار').slice(0, 100),
        email: (user.email || '').slice(0, 200),
        photoURL: (user.photoURL || '').slice(0, 500),
        discordUsername: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const existing = snap.data();
      const nextDisplay = (user.displayName || existing.displayName || 'مستخدم مدار').slice(0, 100);
      const nextEmail = (user.email || existing.email || '').slice(0, 200);
      const nextPhoto = (user.photoURL || existing.photoURL || '').slice(0, 500);
      if (
        existing.displayName !== nextDisplay ||
        existing.email !== nextEmail ||
        existing.photoURL !== nextPhoto
      ) {
        await updateDoc(ref, {
          displayName: nextDisplay,
          email: nextEmail,
          photoURL: nextPhoto,
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export function subscribeMySubscription(
  uid: string,
  onData: (sub: SubscriptionDoc | null) => void,
  onError: (err: Error) => void,
): Unsubscribe {
  const path = `subscriptions/${uid}`;
  return onSnapshot(
    doc(db, 'subscriptions', uid),
    (snap) => {
      onData(snap.exists() ? (snap.data() as SubscriptionDoc) : null);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

export function subscribeMyRequests(
  uid: string,
  onData: (requests: SubscriptionRequestDoc[]) => void,
): Unsubscribe {
  const path = 'subscription_requests';
  const q = query(
    collection(db, path),
    where('userId', '==', uid),
    limit(20),
  );
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<SubscriptionRequestDoc, 'id'>) }))
        .sort((a, b) => (getTimestampMillis(b.createdAt) ?? 0) - (getTimestampMillis(a.createdAt) ?? 0));
      onData(list);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    },
  );
}

export async function createSubscriptionRequest(params: {
  user: User;
  planId: PlanId;
  billingCycle: BillingCycle;
  requestType: RequestType;
  discordUsername: string;
  note: string;
}): Promise<void> {
  const id = `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const path = `subscription_requests/${id}`;
  try {
    await setDoc(doc(db, 'subscription_requests', id), {
      userId: params.user.uid,
      userEmail: (params.user.email || '').slice(0, 200),
      displayName: (params.user.displayName || 'مشترك جديد').slice(0, 100),
      discordUsername: params.discordUsername.trim().slice(0, 80),
      planId: params.planId,
      billingCycle: params.billingCycle,
      requestType: params.requestType,
      note: params.note.trim().slice(0, 500),
      status: 'pending',
      adminNote: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function redeemActivationCode(
  user: User,
  rawCode: string,
): Promise<{ planId: PlanId; durationDays: number; expiresAt: Date }> {
  const code = normalizeActivationCode(rawCode);
  if (!isValidActivationCodeFormat(code)) {
    throw new Error('صيغة كود التفعيل غير صحيحة. مثال: MADAR-PRO-ABCD-1234');
  }

  const codeRef = doc(db, 'activation_codes', code);
  const subRef = doc(db, 'subscriptions', user.uid);

  return runTransaction(db, async (tx) => {
    const codeSnap = await tx.get(codeRef);
    if (!codeSnap.exists()) {
      throw new Error('كود التفعيل غير موجود. تأكد من كتابته بشكل صحيح.');
    }
    const codeData = codeSnap.data() as ActivationCodeDoc;
    if (codeData.isUsed) {
      throw new Error('تم استخدام هذا الكود مسبقاً.');
    }

    const subSnap = await tx.get(subRef);
    const nowMs = Date.now();
    let baseMs = nowMs;
    if (subSnap.exists()) {
      const existingSub = subSnap.data() as SubscriptionDoc;
      const existingExpMs = getTimestampMillis(existingSub.expiresAt);
      if (existingExpMs && existingExpMs > nowMs) {
        baseMs = existingExpMs;
      }
    }

    const durationDays = Number(codeData.durationDays) || 30;
    const expiresDate = new Date(baseMs + durationDays * 86_400_000);
    const limits = getPlanLimits(codeData.planId);

    tx.update(codeRef, {
      isUsed: true,
      usedBy: user.uid,
      usedByEmail: (user.email || '').slice(0, 200),
      updatedAt: serverTimestamp(),
    });

    if (!subSnap.exists()) {
      tx.set(subRef, {
        userId: user.uid,
        userEmail: (user.email || '').slice(0, 200),
        displayName: (user.displayName || 'مشترك مدار').slice(0, 100),
        planId: codeData.planId,
        status: 'active',
        maxBots: limits.maxBots,
        maxRamMb: limits.maxRamMb,
        maxStorageMb: limits.maxStorageMb,
        activatedByCode: code,
        startsAt: Timestamp.fromMillis(nowMs),
        expiresAt: Timestamp.fromDate(expiresDate),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      tx.update(subRef, {
        planId: codeData.planId,
        status: 'active',
        maxBots: limits.maxBots,
        maxRamMb: limits.maxRamMb,
        maxStorageMb: limits.maxStorageMb,
        activatedByCode: code,
        startsAt: Timestamp.fromMillis(nowMs),
        expiresAt: Timestamp.fromDate(expiresDate),
        updatedAt: serverTimestamp(),
      });
    }

    return { planId: codeData.planId, durationDays, expiresAt: expiresDate };
  });
}

// ---------------- Bot Operations ----------------

export function subscribeMyBots(
  uid: string,
  onData: (bots: DiscordBotDoc[]) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  const path = 'bots';
  const q = query(collection(db, path), where('ownerId', '==', uid), limit(50));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<DiscordBotDoc, 'id'>) }))
        .sort((a, b) => (b.lastStartedAtMs || 0) - (a.lastStartedAtMs || 0));
      onData(list);
    },
    (error) => {
      if (onError) {
        onError(error instanceof Error ? error : new Error(String(error)));
      }
    },
  );
}

export async function createBotInstance(params: {
  ownerId: string;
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
}): Promise<string> {
  const botId = `bot_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const path = `bots/${botId}`;
  try {
    const batch = writeBatch(db);
    const botRef = doc(db, 'bots', botId);
    const nowMs = Date.now();

    batch.set(botRef, {
      ownerId: params.ownerId,
      name: params.name.trim().slice(0, 60),
      description: params.description.trim().slice(0, 240),
      runtime: params.runtime,
      template: params.template,
      status: 'offline',
      clientId: params.clientId.trim().slice(0, 40),
      startCommand: (params.startCommand.trim() || getDefaultStartCommand(params.runtime)).slice(0, 120),
      ramLimitMb: Math.round(params.ramLimitMb),
      cpuLimitPct: Math.round(params.cpuLimitPct),
      autoRestart: params.autoRestart,
      guildCount: 0,
      pingMs: 0,
      uptimeSeconds: 0,
      lastStartedAtMs: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const starterFiles = params.initialFiles && params.initialFiles.length > 0
      ? params.initialFiles
      : getStarterFiles(params.runtime, params.template, params.name.trim());
    for (const file of starterFiles) {
      batch.set(doc(db, 'bots', botId, 'files', sanitizeIdSegment(file.id)), {
        path: file.path.slice(0, 120),
        language: file.language,
        content: file.content.slice(0, 60000),
        sizeBytes: new TextEncoder().encode(file.content.slice(0, 60000)).length,
        updatedAt: serverTimestamp(),
      });
    }

    batch.set(doc(db, 'bots', botId, 'envVars', 'DISCORD_TOKEN'), {
      key: 'DISCORD_TOKEN',
      value: '',
      isSecret: true,
      updatedAt: serverTimestamp(),
    });

    batch.set(doc(db, 'bots', botId, 'envVars', 'PREFIX'), {
      key: 'PREFIX',
      value: '!',
      isSecret: false,
      updatedAt: serverTimestamp(),
    });

    batch.set(doc(db, 'bots', botId, 'logs', `log_${nowMs}_init`), {
      level: 'system',
      message: `تم إنشاء لوحة البوت وتجهيز الملفات (${params.runtime}). أضف DISCORD_TOKEN في ملف .env ثم اضغط تشغيل.`,
      timestampMs: nowMs,
      createdAt: serverTimestamp(),
    });

    await batch.commit();
    return botId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function bulkUpdateBotsStatus(
  bots: DiscordBotDoc[],
  nextStatus: BotStatus,
): Promise<void> {
  const targets = bots.filter((b) => b.status !== nextStatus);
  await Promise.all(
    targets.map((b) =>
      updateBotStatus(
        b,
        nextStatus,
        nextStatus === 'online'
          ? `[STARTED] تشغيل جماعي للوحة ${b.name}`
          : `[STOPPED] إيقاف جماعي للوحة ${b.name}`,
      ),
    ),
  );
}

export async function updateBotStatus(
  bot: DiscordBotDoc,
  nextStatus: BotStatus,
  logMessage?: string,
): Promise<void> {
  const path = `bots/${bot.id}`;
  const nowMs = Date.now();
  try {
    const batch = writeBatch(db);
    const botRef = doc(db, 'bots', bot.id);
    const nextPing = nextStatus === 'online' ? 32 + Math.floor(Math.random() * 28) : 0;
    const nextGuilds = nextStatus === 'online' ? Math.max(bot.guildCount, 1) : bot.guildCount;

    batch.update(botRef, {
      status: nextStatus,
      pingMs: nextPing,
      guildCount: nextGuilds,
      uptimeSeconds: nextStatus === 'online' ? Math.max(bot.uptimeSeconds, 12) : 0,
      lastStartedAtMs: nextStatus === 'online' ? nowMs : bot.lastStartedAtMs,
      updatedAt: serverTimestamp(),
    });

    if (logMessage) {
      batch.set(doc(db, 'bots', bot.id, 'logs', `log_${nowMs}_${Math.random().toString(36).slice(2, 5)}`), {
        level: nextStatus === 'online' ? 'system' : nextStatus === 'offline' ? 'warn' : 'info',
        message: logMessage.slice(0, 1000),
        timestampMs: nowMs,
        createdAt: serverTimestamp(),
      });
    }

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateBotSettings(
  botId: string,
  updates: {
    name: string;
    description: string;
    runtime: BotRuntime;
    clientId: string;
    startCommand: string;
    ramLimitMb: number;
    cpuLimitPct: number;
    autoRestart: boolean;
  },
): Promise<void> {
  const path = `bots/${botId}`;
  try {
    await updateDoc(doc(db, 'bots', botId), {
      name: updates.name.trim().slice(0, 60),
      description: updates.description.trim().slice(0, 240),
      runtime: updates.runtime,
      clientId: updates.clientId.trim().slice(0, 40),
      startCommand: updates.startCommand.trim().slice(0, 120),
      ramLimitMb: Math.round(updates.ramLimitMb),
      cpuLimitPct: Math.round(updates.cpuLimitPct),
      autoRestart: updates.autoRestart,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteBotInstance(botId: string): Promise<void> {
  const path = `bots/${botId}`;
  try {
    await deleteDoc(doc(db, 'bots', botId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ---------------- Bot Files ----------------

export function subscribeBotFiles(
  botId: string,
  onData: (files: BotFileDoc[]) => void,
): Unsubscribe {
  const path = `bots/${botId}/files`;
  const q = query(collection(db, 'bots', botId, 'files'), limit(50));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<BotFileDoc, 'id'>) }))
        .sort((a, b) => a.path.localeCompare(b.path));
      onData(list);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    },
  );
}

export async function saveBotFile(
  botId: string,
  fileId: string,
  filePath: string,
  content: string,
  language?: FileLanguage,
): Promise<void> {
  const cleanId = sanitizeIdSegment(fileId);
  const path = `bots/${botId}/files/${cleanId}`;
  try {
    await setDoc(doc(db, 'bots', botId, 'files', cleanId), {
      path: filePath.trim().slice(0, 120),
      language: language || detectLanguageFromPath(filePath),
      content: content.slice(0, 60000),
      sizeBytes: new TextEncoder().encode(content.slice(0, 60000)).length,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteBotFile(botId: string, fileId: string): Promise<void> {
  const path = `bots/${botId}/files/${fileId}`;
  try {
    await deleteDoc(doc(db, 'bots', botId, 'files', fileId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ---------------- Bot Env Vars ----------------

export function subscribeBotEnvVars(
  botId: string,
  onData: (vars: BotEnvVarDoc[]) => void,
): Unsubscribe {
  const path = `bots/${botId}/envVars`;
  const q = query(collection(db, 'bots', botId, 'envVars'), limit(50));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<BotEnvVarDoc, 'id'>) }))
        .sort((a, b) => a.key.localeCompare(b.key));
      onData(list);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    },
  );
}

export async function saveBotEnvVar(
  botId: string,
  key: string,
  value: string,
  isSecret: boolean,
): Promise<void> {
  const cleanKey = key.trim().toUpperCase();
  const path = `bots/${botId}/envVars/${cleanKey}`;
  try {
    await setDoc(doc(db, 'bots', botId, 'envVars', cleanKey), {
      key: cleanKey.slice(0, 64),
      value: value.slice(0, 2000),
      isSecret,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteBotEnvVar(botId: string, envId: string): Promise<void> {
  const path = `bots/${botId}/envVars/${envId}`;
  try {
    await deleteDoc(doc(db, 'bots', botId, 'envVars', envId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ---------------- Bot Logs ----------------

export function subscribeBotLogs(
  botId: string,
  onData: (logs: BotLogDoc[]) => void,
): Unsubscribe {
  const path = `bots/${botId}/logs`;
  const q = query(
    collection(db, 'bots', botId, 'logs'),
    orderBy('timestampMs', 'asc'),
    limit(150),
  );
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<BotLogDoc, 'id'>) }));
      onData(list);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    },
  );
}

export async function appendBotLog(
  botId: string,
  level: LogLevel,
  message: string,
): Promise<void> {
  const nowMs = Date.now();
  const logId = `log_${nowMs}_${Math.random().toString(36).slice(2, 6)}`;
  const path = `bots/${botId}/logs/${logId}`;
  try {
    await setDoc(doc(db, 'bots', botId, 'logs', logId), {
      level,
      message: message.slice(0, 1000),
      timestampMs: nowMs,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function clearBotLogs(botId: string, logs: BotLogDoc[]): Promise<void> {
  const path = `bots/${botId}/logs`;
  try {
    const batch = writeBatch(db);
    for (const item of logs.slice(0, 400)) {
      batch.delete(doc(db, 'bots', botId, 'logs', item.id));
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ---------------- Admin Operations ----------------

export async function adminFetchOverview(): Promise<{
  subscriptions: SubscriptionDoc[];
  requests: SubscriptionRequestDoc[];
  codes: ActivationCodeDoc[];
  bots: DiscordBotDoc[];
}> {
  try {
    const [subsSnap, reqsSnap, codesSnap, botsSnap] = await Promise.all([
      getDocs(query(collection(db, 'subscriptions'), limit(100))),
      getDocs(query(collection(db, 'subscription_requests'), limit(100))),
      getDocs(query(collection(db, 'activation_codes'), limit(100))),
      getDocs(query(collection(db, 'bots'), limit(100))),
    ]);

    const subscriptions = subsSnap.docs.map((d) => d.data() as SubscriptionDoc);
    const requests = reqsSnap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<SubscriptionRequestDoc, 'id'>) }))
      .sort((a, b) => (getTimestampMillis(b.createdAt) ?? 0) - (getTimestampMillis(a.createdAt) ?? 0));
    const codes = codesSnap.docs
      .map((d) => d.data() as ActivationCodeDoc)
      .sort((a, b) => (getTimestampMillis(b.createdAt) ?? 0) - (getTimestampMillis(a.createdAt) ?? 0));
    const bots = botsSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<DiscordBotDoc, 'id'>) }));

    return { subscriptions, requests, codes, bots };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'admin_overview');
  }
}

export async function adminUpsertSubscription(params: {
  userId: string;
  userEmail: string;
  displayName: string;
  planId: PlanId;
  status: SubscriptionStatus;
  durationDays: number;
  extendFromExisting?: boolean;
}): Promise<void> {
  const path = `subscriptions/${params.userId}`;
  try {
    const ref = doc(db, 'subscriptions', params.userId);
    const snap = await getDoc(ref);
    const limits = getPlanLimits(params.planId);
    const nowMs = Date.now();
    let baseMs = nowMs;

    if (params.extendFromExisting && snap.exists()) {
      const existingExp = getTimestampMillis((snap.data() as SubscriptionDoc).expiresAt);
      if (existingExp && existingExp > nowMs) baseMs = existingExp;
    }

    const expiresDate = new Date(baseMs + params.durationDays * 86_400_000);

    if (!snap.exists()) {
      await setDoc(ref, {
        userId: params.userId,
        userEmail: params.userEmail.slice(0, 200),
        displayName: params.displayName.slice(0, 100),
        planId: params.planId,
        status: params.status,
        maxBots: limits.maxBots,
        maxRamMb: limits.maxRamMb,
        maxStorageMb: limits.maxStorageMb,
        activatedByCode: 'ADMIN_GRANT',
        startsAt: Timestamp.fromMillis(nowMs),
        expiresAt: Timestamp.fromDate(expiresDate),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        userEmail: params.userEmail.slice(0, 200),
        displayName: params.displayName.slice(0, 100),
        planId: params.planId,
        status: params.status,
        maxBots: limits.maxBots,
        maxRamMb: limits.maxRamMb,
        maxStorageMb: limits.maxStorageMb,
        startsAt: Timestamp.fromMillis(nowMs),
        expiresAt: Timestamp.fromDate(expiresDate),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function adminSetSubscriptionStatus(
  userId: string,
  status: SubscriptionStatus,
): Promise<void> {
  const path = `subscriptions/${userId}`;
  try {
    await updateDoc(doc(db, 'subscriptions', userId), {
      status,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function adminReviewRequest(
  req: SubscriptionRequestDoc,
  decision: 'approved' | 'rejected',
  adminNote: string,
): Promise<void> {
  const reqPath = `subscription_requests/${req.id}`;
  try {
    await updateDoc(doc(db, 'subscription_requests', req.id), {
      status: decision,
      adminNote: adminNote.trim().slice(0, 300),
      updatedAt: serverTimestamp(),
    });

    if (decision === 'approved') {
      await adminUpsertSubscription({
        userId: req.userId,
        userEmail: req.userEmail,
        displayName: req.displayName,
        planId: req.planId,
        status: 'active',
        durationDays: getDurationDaysForCycle(req.billingCycle),
        extendFromExisting: req.requestType !== 'new',
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, reqPath);
  }
}

export async function adminGenerateActivationCode(params: {
  adminUid: string;
  planId: PlanId;
  durationDays: number;
  note: string;
}): Promise<string> {
  const code = generateActivationCode(params.planId);
  const path = `activation_codes/${code}`;
  try {
    await setDoc(doc(db, 'activation_codes', code), {
      code,
      planId: params.planId,
      durationDays: Math.max(1, Math.min(3650, Math.round(params.durationDays))),
      isUsed: false,
      usedBy: '',
      usedByEmail: '',
      createdBy: params.adminUid,
      note: params.note.trim().slice(0, 200),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return code;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function adminDeleteActivationCode(code: string): Promise<void> {
  const path = `activation_codes/${code}`;
  try {
    await deleteDoc(doc(db, 'activation_codes', code));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
