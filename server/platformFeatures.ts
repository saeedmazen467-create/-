import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import JSZip from 'jszip';
import type {
  AdminAuditLogDoc,
  AdminRevenueReport,
  AutoRestartSchedule,
  BillingInvoiceDoc,
  BotBackupDoc,
  BotFileDoc,
  FileLanguage,
  PlanId,
  PlanSpec,
} from '../src/types/hosting.ts';
import { isSafeBotRelativePath, sanitizeBotFolderId } from './botProcessManager.ts';
import type { ServerDatabase } from './store.ts';

const BOT_BACKUPS_ROOT = path.resolve('data', 'bot-backups');
const DB_BACKUPS_ROOT = path.resolve('data', 'db-backups');

// ---------- #30 Sliding-window Rate Limiter ----------
export function createRateLimiter(options: { windowMs: number; max: number; message?: string }) {
  const hits = new Map<string, number[]>();
  const { windowMs, max, message = 'طلبات كثيرة جداً، حاول بعد لحظات.' } = options;

  return (req: Request, res: Response, next: NextFunction) => {
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown')
      .split(',')[0]
      .trim();
    const key = `${ip}:${req.baseUrl || ''}${req.path}`;
    const now = Date.now();
    const cutoff = now - windowMs;
    const arr = (hits.get(key) || []).filter((ts) => ts > cutoff);
    if (arr.length >= max) {
      res.status(429).json({ error: message });
      return;
    }
    arr.push(now);
    hits.set(key, arr);
    // Occasional prune to keep memory bounded
    if (hits.size > 5000) {
      for (const [k, list] of hits.entries()) {
        const fresh = list.filter((ts) => ts > cutoff);
        if (fresh.length === 0) hits.delete(k);
        else hits.set(k, fresh);
      }
    }
    next();
  };
}

// ---------- #30 Bot Storage Quota Helpers ----------
export const MAX_BOT_FILES_COUNT = 250;

export function computeBotStorageBytes(files: BotFileDoc[]): number {
  return files.reduce((sum, f) => sum + Buffer.byteLength(f.content || '', 'utf8'), 0);
}

export function checkBotStorageQuota(params: {
  existingFiles: BotFileDoc[];
  incomingPath: string;
  incomingContent: string;
  maxStorageMb: number;
}): { allowed: boolean; error?: string; totalBytes: number } {
  const { existingFiles, incomingPath, incomingContent, maxStorageMb } = params;
  const maxBytes = Math.max(5, Number(maxStorageMb) || 50) * 1024 * 1024;
  const incomingBytes = Buffer.byteLength(incomingContent || '', 'utf8');
  if (incomingBytes > 2 * 1024 * 1024) {
    return { allowed: false, error: 'حجم الملف الواحد يتجاوز الحد الأقصى (2 MB).', totalBytes: incomingBytes };
  }
  const normalizedTarget = incomingPath.replace(/\\/g, '/').trim().toLowerCase();
  const withoutCurrent = existingFiles.filter(
    (f) => f.path.replace(/\\/g, '/').trim().toLowerCase() !== normalizedTarget,
  );
  if (withoutCurrent.length + 1 > MAX_BOT_FILES_COUNT) {
    return {
      allowed: false,
      error: `وصلت للحد الأقصى لعدد الملفات (${MAX_BOT_FILES_COUNT} ملف لكل بوت).`,
      totalBytes: computeBotStorageBytes(existingFiles),
    };
  }
  const totalBytes = computeBotStorageBytes(withoutCurrent) + incomingBytes;
  if (totalBytes > maxBytes) {
    return {
      allowed: false,
      error: `تجاوزت المساحة التخزينية المسموحة (${maxStorageMb} MB). احذف بعض الملفات أو رقِّ الباقة.`,
      totalBytes,
    };
  }
  return { allowed: true, totalBytes };
}

// ---------- #3 Referral & #18 Invite Token Helpers ----------
export function generateReferralCode(discordId: string): string {
  const suffix = crypto.createHash('sha256').update(discordId).digest('hex').slice(0, 6).toUpperCase();
  return `Q1-${suffix}`;
}

export function generateInviteToken(): string {
  return crypto.randomBytes(18).toString('base64url');
}

export function getReferralRewardPercent(): number {
  const raw = Number(process.env['REFERRAL_REWARD_PCT'] || '10');
  if (!Number.isFinite(raw) || raw < 0 || raw > 50) return 10;
  return raw;
}

// ---------- #8 Admin Revenue Report Calculator ----------
export function buildAdminRevenueReport(
  invoices: BillingInvoiceDoc[],
  plans: Record<PlanId, PlanSpec>,
  nowMs = Date.now(),
): AdminRevenueReport {
  const sarRate = Number(process.env['USD_TO_SAR_RATE'] || '3.75') || 3.75;
  const toSar = (inv: BillingInvoiceDoc) =>
    inv.currency === 'SAR' ? inv.displayAmount : Math.round(inv.displayAmount * sarRate * 100) / 100;

  const todayKey = new Date(nowMs).toISOString().slice(0, 10);
  const monthKey = todayKey.slice(0, 7);

  let todaySar = 0;
  let monthSar = 0;
  let totalSar = 0;
  let paidCount = 0;
  let renewCount = 0;
  const planCounts: Record<string, number> = {};
  const dayBuckets = new Map<string, { revenueSar: number; orders: number }>();

  for (let i = 13; i >= 0; i--) {
    const key = new Date(nowMs - i * 86400_000).toISOString().slice(0, 10);
    dayBuckets.set(key, { revenueSar: 0, orders: 0 });
  }

  for (const inv of invoices) {
    if (inv.status !== 'paid') continue;
    const amt = toSar(inv);
    const paidDay = new Date(inv.paidAtMs || inv.createdAtMs).toISOString().slice(0, 10);
    paidCount++;
    totalSar += amt;
    if (inv.type === 'renew') renewCount++;
    if (paidDay === todayKey) todaySar += amt;
    if (paidDay.startsWith(monthKey)) monthSar += amt;
    if (inv.type !== 'wallet_topup') {
      planCounts[inv.planId] = (planCounts[inv.planId] || 0) + 1;
    }
    const bucket = dayBuckets.get(paidDay);
    if (bucket) {
      bucket.revenueSar = Math.round((bucket.revenueSar + amt) * 100) / 100;
      bucket.orders += 1;
    }
  }

  let topPlanId: PlanId | null = null;
  let topCount = 0;
  for (const [pid, count] of Object.entries(planCounts)) {
    if (count > topCount) {
      topCount = count;
      topPlanId = pid as PlanId;
    }
  }

  return {
    todaySar: Math.round(todaySar * 100) / 100,
    monthSar: Math.round(monthSar * 100) / 100,
    totalSar: Math.round(totalSar * 100) / 100,
    paidCount,
    renewCount,
    topPlanId,
    topPlanNameAr: topPlanId ? plans[topPlanId]?.nameAr || topPlanId : 'لا يوجد بعد',
    dailySeries: Array.from(dayBuckets.entries()).map(([date, val]) => ({
      date,
      revenueSar: val.revenueSar,
      orders: val.orders,
    })),
  };
}

// ---------- #9 Per-Bot Backups (Stored safely on disk) ----------
export function saveBotBackupSnapshot(params: {
  db: ServerDatabase;
  botId: string;
  files: BotFileDoc[];
  label: string;
  reason: BotBackupDoc['reason'];
  createdBy: string;
  maxKeep?: number;
}): BotBackupDoc {
  const { db, botId, files, label, reason, createdBy, maxKeep = 7 } = params;
  const safeBotId = sanitizeBotFolderId(botId);
  const backupId = `bk_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const dir = path.join(BOT_BACKUPS_ROOT, safeBotId);
  fs.mkdirSync(dir, { recursive: true });
  const totalBytes = computeBotStorageBytes(files);
  const snapshotPath = path.join(dir, `${backupId}.json`);
  fs.writeFileSync(snapshotPath, JSON.stringify({ files }), { encoding: 'utf8', mode: 0o600 });

  const doc: BotBackupDoc = {
    id: backupId,
    botId,
    label: label.slice(0, 80) || 'نسخة احتياطية',
    reason,
    fileCount: files.length,
    totalBytes,
    createdBy,
    createdAtMs: Date.now(),
  };

  if (!db.botBackups) db.botBackups = {};
  const list = [doc, ...(db.botBackups[botId] || [])];
  const overflow = list.slice(maxKeep);
  db.botBackups[botId] = list.slice(0, maxKeep);

  for (const old of overflow) {
    try {
      const oldPath = path.join(dir, `${old.id.replace(/[^a-zA-Z0-9_-]/g, '')}.json`);
      if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
    } catch {
      // ignore cleanup errors
    }
  }
  return doc;
}

export function readBotBackupSnapshot(botId: string, backupId: string): BotFileDoc[] | null {
  if (!/^bk_\d+_[a-f0-9]{8}$/.test(backupId)) return null;
  const safeBotId = sanitizeBotFolderId(botId);
  const snapshotPath = path.resolve(BOT_BACKUPS_ROOT, safeBotId, `${backupId}.json`);
  const expectedRoot = path.resolve(BOT_BACKUPS_ROOT, safeBotId) + path.sep;
  if (!snapshotPath.startsWith(expectedRoot) || !fs.existsSync(snapshotPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(snapshotPath, 'utf8')) as { files?: BotFileDoc[] };
    return Array.isArray(parsed.files) ? parsed.files : null;
  } catch {
    return null;
  }
}

// ---------- #10 Scheduled Auto-Restart Check ----------
export function shouldRunScheduledRestart(
  schedule: AutoRestartSchedule | undefined,
  lastRestartAtMs: number | undefined,
  nowMs = Date.now(),
): boolean {
  if (!schedule || schedule === 'off') return false;
  const elapsed = nowMs - (lastRestartAtMs || 0);
  if (schedule === 'every_6h') return elapsed >= 6 * 3600 * 1000;
  if (schedule === 'every_12h') return elapsed >= 12 * 3600 * 1000;
  if (schedule === 'daily_4am') {
    const d = new Date(nowMs);
    // Run during 04:00–04:09 UTC+3 (Asia/Riyadh 4 AM -> 01:00 UTC)
    const riyadhHour = (d.getUTCHours() + 3) % 24;
    if (riyadhHour === 4 && d.getUTCMinutes() < 10) {
      return elapsed >= 20 * 3600 * 1000;
    }
  }
  return false;
}

// ---------- #11 Real Process Metrics Sampling ----------
export function sampleProcessRamMb(pid: number | null | undefined): number {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return 0;
  try {
    // Linux /proc/<pid>/status gives real RSS without spawning a shell
    const statusPath = `/proc/${pid}/status`;
    if (fs.existsSync(statusPath)) {
      const content = fs.readFileSync(statusPath, 'utf8');
      const m = content.match(/^VmRSS:\s+(\d+)\s+kB/m);
      if (m) return Math.round((Number(m[1]) / 1024) * 10) / 10;
    }
  } catch {
    // fall through
  }
  return 0;
}

// ---------- #13 Safe GitHub Repo Validator & Zipball Pull ----------
export function parseGithubRepoUrl(rawUrl: string): { owner: string; repo: string; normalizedUrl: string } | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') return null;
  const parts = parsed.pathname.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, '');
  if (!/^[A-Za-z0-9_.-]{1,60}$/.test(owner) || !/^[A-Za-z0-9_.-]{1,100}$/.test(repo)) return null;
  return { owner, repo, normalizedUrl: `https://github.com/${owner}/${repo}` };
}

function guessLang(filePath: string): FileLanguage {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.ts') || lower.endsWith('.tsx')) return 'typescript';
  if (lower.endsWith('.py')) return 'python';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.env') || lower.startsWith('.env')) return 'env';
  if (lower.endsWith('.md') || lower.endsWith('.txt')) return 'text';
  return 'javascript';
}

export async function pullGithubRepoFiles(params: {
  repoUrl: string;
  branch?: string;
  maxStorageMb: number;
}): Promise<{ files: BotFileDoc[]; repo: string; branch: string }> {
  const parsed = parseGithubRepoUrl(params.repoUrl);
  if (!parsed) {
    throw new Error('رابط مستودع GitHub غير صالح. يجب أن يكون مثل https://github.com/user/repo');
  }
  const branch = (params.branch || 'main').trim();
  if (!/^[A-Za-z0-9_./-]{1,80}$/.test(branch) || branch.includes('..')) {
    throw new Error('اسم الفرع (branch) غير صالح.');
  }
  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/zipball/${encodeURIComponent(branch)}`;
  const res = await fetch(apiUrl, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Q1Host-BotPanel/1.0',
    },
  });
  if (!res.ok) {
    throw new Error(`تعذر سحب الملفات من GitHub (${res.status}). تأكد أن المستودع عام وأن اسم الفرع صحيح.`);
  }
  const arrBuf = await res.arrayBuffer();
  if (arrBuf.byteLength > 20 * 1024 * 1024) {
    throw new Error('حجم المستودع كبير جداً (يتجاوز 20 MB).');
  }
  const zip = await JSZip.loadAsync(arrBuf);
  const maxBytes = Math.max(5, params.maxStorageMb) * 1024 * 1024;
  const textExt = /\.(js|mjs|cjs|ts|tsx|py|json|env|txt|md|yml|yaml|cfg|ini|bat|sh)$/i;
  const files: BotFileDoc[] = [];
  let totalBytes = 0;

  for (const [entryName, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    // Strip top-level GitHub wrapper folder (owner-repo-sha/)
    const slashIdx = entryName.indexOf('/');
    const relPath = slashIdx >= 0 ? entryName.slice(slashIdx + 1) : entryName;
    if (!relPath || !isSafeBotRelativePath(relPath)) continue;
    const base = relPath.split('/').pop() || relPath;
    if (!textExt.test(relPath) && !base.startsWith('.env')) continue;
    if (files.length >= MAX_BOT_FILES_COUNT) break;

    const content = await entry.async('string');
    const size = Buffer.byteLength(content, 'utf8');
    if (size > 1024 * 1024) continue;
    if (totalBytes + size > maxBytes) {
      throw new Error(`المستودع يتجاوز المساحة المسموحة (${params.maxStorageMb} MB).`);
    }
    totalBytes += size;
    files.push({
      id: `gh_${crypto.randomBytes(6).toString('hex')}`,
      path: relPath,
      language: guessLang(relPath),
      content,
      sizeBytes: size,
      updatedAt: Date.now(),
    });
  }

  if (files.length === 0) {
    throw new Error('لم يتم العثور على ملفات كود نصية داخل المستودع.');
  }
  return { files, repo: parsed.normalizedUrl, branch };
}

// ---------- #29 Automated Daily Full Database Backup ----------
export function runDailyDbBackup(db: ServerDatabase, maxDays = 14): { fileName: string; sizeBytes: number } {
  fs.mkdirSync(DB_BACKUPS_ROOT, { recursive: true });
  const dateKey = new Date().toISOString().slice(0, 10);
  const fileName = `db-${dateKey}.json`;
  const target = path.join(DB_BACKUPS_ROOT, fileName);
  const payload = JSON.stringify(db);
  fs.writeFileSync(target, payload, { encoding: 'utf8', mode: 0o600 });

  const all = fs
    .readdirSync(DB_BACKUPS_ROOT)
    .filter((f) => /^db-\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort()
    .reverse();
  for (const old of all.slice(maxDays)) {
    try {
      fs.unlinkSync(path.join(DB_BACKUPS_ROOT, old));
    } catch {
      // ignore
    }
  }
  return { fileName, sizeBytes: Buffer.byteLength(payload, 'utf8') };
}

export function listDbBackups(): Array<{ fileName: string; sizeBytes: number; createdAtMs: number }> {
  if (!fs.existsSync(DB_BACKUPS_ROOT)) return [];
  return fs
    .readdirSync(DB_BACKUPS_ROOT)
    .filter((f) => /^db-\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort()
    .reverse()
    .map((fileName) => {
      const stat = fs.statSync(path.join(DB_BACKUPS_ROOT, fileName));
      return { fileName, sizeBytes: stat.size, createdAtMs: stat.mtimeMs };
    });
}

export function resolveSafeDbBackupPath(fileName: string): string | null {
  if (!/^db-\d{4}-\d{2}-\d{2}\.json$/.test(fileName)) return null;
  const target = path.resolve(DB_BACKUPS_ROOT, fileName);
  const rootWithSep = path.resolve(DB_BACKUPS_ROOT) + path.sep;
  if (!target.startsWith(rootWithSep) || !fs.existsSync(target)) return null;
  return target;
}

// ---------- #27 Admin Audit Log Helper ----------
export function appendAuditLog(
  db: ServerDatabase,
  entry: Omit<AdminAuditLogDoc, 'id' | 'createdAtMs'>,
): AdminAuditLogDoc {
  const doc: AdminAuditLogDoc = {
    ...entry,
    id: `aud_${crypto.randomBytes(6).toString('hex')}`,
    createdAtMs: Date.now(),
  };
  if (!db.adminAuditLogs) db.adminAuditLogs = [];
  db.adminAuditLogs.unshift(doc);
  if (db.adminAuditLogs.length > 300) {
    db.adminAuditLogs = db.adminAuditLogs.slice(0, 300);
  }
  return doc;
}

// ---------- #19 Optional Discord Webhook Forward for Tickets ----------
export async function notifyTicketsDiscordWebhook(params: {
  ticketNumber: string;
  userDisplayName: string;
  subject: string;
  category: string;
  body: string;
}): Promise<void> {
  const url = process.env['DISCORD_TICKETS_WEBHOOK_URL']?.trim();
  if (!url || !url.startsWith('https://discord.com/api/webhooks/')) return;
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        embeds: [
          {
            title: `🎫 تذكرة جديدة ${params.ticketNumber} — ${params.subject}`.slice(0, 200),
            description: params.body.slice(0, 600),
            color: 0x2563eb,
            fields: [
              { name: 'العميل', value: params.userDisplayName.slice(0, 100), inline: true },
              { name: 'القسم', value: params.category, inline: true },
            ],
            timestamp: new Date().toISOString(),
          },
        ],
      }),
    });
  } catch {
    // non-fatal
  }
}
