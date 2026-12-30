import crypto from 'node:crypto';
import type { BanRecordDoc } from '../src/types/hosting.ts';

export const DEVICE_COOKIE_NAME = 'q1_did';
export const DEVICE_COOKIE_MAX_AGE_MS = 2 * 365 * 24 * 60 * 60 * 1000; // 2 years
const MAX_TRACKED_HASHES = 10;

const DEVICE_ID_REGEX = /^[a-f0-9]{48}$/;

export function generateDeviceId(): string {
  return crypto.randomBytes(24).toString('hex');
}

export function isValidDeviceId(value: unknown): value is string {
  return typeof value === 'string' && DEVICE_ID_REGEX.test(value);
}

/**
 * Normalizes a client IP address (strips IPv4-mapped IPv6 prefix and whitespace).
 * Returns empty string for missing, invalid, or loopback addresses so local
 * server health checks and dev tooling can never be locked out.
 */
export function normalizeClientIp(rawIp: string | undefined | null): string {
  if (!rawIp || typeof rawIp !== 'string') return '';
  let ip = rawIp.trim().toLowerCase();
  if (!ip) return '';
  // Strip IPv4-mapped IPv6 prefix (e.g. ::ffff:82.47.102.223 -> 82.47.102.223)
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  // Ignore loopback addresses so local processes are never self-banned
  if (ip === '127.0.0.1' || ip === '::1' || ip === '0.0.0.0' || ip === 'localhost') {
    return '';
  }
  return ip;
}

/**
 * Produces a deterministic SHA-256 hash of an IP address or device ID so
 * store.json never needs to retain raw visitor IP addresses or raw cookie values.
 */
export function hashBanIdentifier(kind: 'ip' | 'device', value: string): string {
  return crypto
    .createHash('sha256')
    .update(`q1host:${kind}:${value}`, 'utf8')
    .digest('hex');
}

export function appendTrackedHash(
  existing: string[] | undefined,
  nextHash: string,
  max = MAX_TRACKED_HASHES,
): string[] {
  if (!nextHash) return existing ? [...existing] : [];
  const filtered = (existing || []).filter((h) => typeof h === 'string' && h && h !== nextHash);
  filtered.push(nextHash);
  if (filtered.length > max) {
    return filtered.slice(filtered.length - max);
  }
  return filtered;
}

export interface DeviceBanMatch {
  ban: BanRecordDoc;
  matchedBy: 'device' | 'ip';
}

export function findActiveDeviceOrIpBan(
  bans: BanRecordDoc[],
  deviceHash: string,
  ipHash: string,
): DeviceBanMatch | null {
  for (const ban of bans) {
    if (!ban.active) continue;
    if (deviceHash && Array.isArray(ban.deviceHashes) && ban.deviceHashes.includes(deviceHash)) {
      return { ban, matchedBy: 'device' };
    }
    if (ipHash && Array.isArray(ban.ipHashes) && ban.ipHashes.includes(ipHash)) {
      return { ban, matchedBy: 'ip' };
    }
  }
  return null;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderDeviceBannedHtml(reason: string): string {
  const safeReason = escapeHtml(reason || 'تم حظر هذا الجهاز من الوصول إلى الموقع من قبل الإدارة.');
  return `<!doctype html>
<html lang="ar" dir="rtl">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>تم حظر الوصول — Q1 Host</title>
    <style>
      * { box-sizing: border-box; }
      body {
        margin: 0;
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 20px;
        background: #070A0F;
        color: #E2E8F0;
        font-family: system-ui, -apple-system, 'Segoe UI', Tahoma, Arial, sans-serif;
      }
      .card {
        max-width: 440px;
        width: 100%;
        background: #11151E;
        border: 1px solid rgba(239, 68, 68, 0.4);
        border-radius: 16px;
        padding: 32px 24px;
        text-align: center;
      }
      .icon {
        width: 56px;
        height: 56px;
        margin: 0 auto 18px;
        border-radius: 14px;
        background: rgba(239, 68, 68, 0.12);
        border: 1px solid rgba(239, 68, 68, 0.35);
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 26px;
        color: #F87171;
      }
      h1 {
        margin: 0 0 10px;
        font-size: 22px;
        font-weight: 800;
        color: #FFFFFF;
      }
      p {
        margin: 0 0 14px;
        font-size: 14px;
        line-height: 1.7;
        color: #CBD5E1;
      }
      .reason {
        margin: 16px 0;
        padding: 12px 14px;
        border-radius: 10px;
        background: #0A0D12;
        border: 1px solid #1E2534;
        color: #FCA5A5;
        font-size: 13px;
        word-break: break-word;
      }
      .brand {
        margin-top: 18px;
        font-size: 12px;
        color: #64748B;
        direction: ltr;
      }
    </style>
  </head>
  <body>
    <main class="card">
      <div class="icon">⛔</div>
      <h1>تم حظر جهازك من الدخول</h1>
      <p>لا يمكنك الوصول إلى موقع <strong dir="ltr">Q1 Host</strong> أو تسجيل الدخول من هذا الجهاز حتى يتم فك الحظر من قبل الإدارة.</p>
      <div class="reason">السبب: ${safeReason}</div>
      <div class="brand">Q1 Host • Access Blocked</div>
    </main>
  </body>
</html>`;
}
