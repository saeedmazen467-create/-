export const OWNER_DISCORD_ID = '985585138463289344';

export interface AccessSubscriptionLike {
  status: 'active' | 'suspended' | 'expired';
  expiresAtMs?: number | null;
}

export interface BanRecordLike {
  discordId: string;
  active: boolean;
}

export interface StaffAdminLike {
  discordId: string;
}

export function isValidDiscordSnowflake(value: string): boolean {
  return /^\d{17,20}$/.test(value.trim());
}

export function isOwnerDiscordId(discordId: string | null | undefined): boolean {
  if (!discordId) return false;
  return discordId.trim() === OWNER_DISCORD_ID;
}

export function isStaffOrOwner(
  discordId: string | null | undefined,
  staffList: StaffAdminLike[],
): boolean {
  if (!discordId) return false;
  const clean = discordId.trim();
  if (clean === OWNER_DISCORD_ID) return true;
  return staffList.some((s) => s.discordId === clean);
}

export function canRemoveStaff(targetDiscordId: string, actorDiscordId: string): {
  allowed: boolean;
  reason?: string;
} {
  if (!isOwnerDiscordId(actorDiscordId)) {
    return { allowed: false, reason: 'فقط المالك الأساسي يمكنه إدارة أعضاء الإدارة.' };
  }
  if (isOwnerDiscordId(targetDiscordId)) {
    return { allowed: false, reason: 'لا يمكن إزالة المالك الأساسي من الإدارة.' };
  }
  return { allowed: true };
}

export function isBannedUser(
  discordId: string | null | undefined,
  bans: BanRecordLike[],
): boolean {
  if (!discordId) return false;
  const clean = discordId.trim();
  // Owner can never be locked out by a ban record
  if (clean === OWNER_DISCORD_ID) return false;
  return bans.some((b) => b.discordId === clean && b.active);
}

export function hasActiveSubRecord(
  sub: AccessSubscriptionLike | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!sub || sub.status !== 'active') return false;
  if (!sub.expiresAtMs || typeof sub.expiresAtMs !== 'number') return false;
  return sub.expiresAtMs > nowMs;
}

export function canAccessDashboard(params: {
  discordId: string | null | undefined;
  staffList: StaffAdminLike[];
  bans: BanRecordLike[];
  subscription: AccessSubscriptionLike | null | undefined;
  nowMs?: number;
}): { allowed: boolean; reason: 'ok' | 'unauthenticated' | 'banned' | 'no_subscription' } {
  const { discordId, staffList, bans, subscription, nowMs = Date.now() } = params;
  if (!discordId) return { allowed: false, reason: 'unauthenticated' };
  if (isBannedUser(discordId, bans)) return { allowed: false, reason: 'banned' };
  if (isStaffOrOwner(discordId, staffList)) return { allowed: true, reason: 'ok' };
  if (hasActiveSubRecord(subscription, nowMs)) return { allowed: true, reason: 'ok' };
  return { allowed: false, reason: 'no_subscription' };
}

export function formatDiscordAvatarUrl(
  discordId: string,
  avatarHash: string | null | undefined,
  discriminator?: string | null,
): string {
  if (avatarHash) {
    const ext = avatarHash.startsWith('a_') ? 'gif' : 'png';
    return `https://cdn.discordapp.com/avatars/${discordId}/${avatarHash}.${ext}?size=256`;
  }
  if (discriminator && discriminator !== '0' && /^\d+$/.test(discriminator)) {
    const index = Number(discriminator) % 5;
    return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
  }
  try {
    const index = Number((BigInt(discordId) >> 22n) % 6n);
    return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
  } catch {
    return 'https://cdn.discordapp.com/embed/avatars/0.png';
  }
}

export function formatDiscordBannerUrl(
  discordId: string,
  bannerHash: string | null | undefined,
): string | null {
  if (!bannerHash) return null;
  const ext = bannerHash.startsWith('a_') ? 'gif' : 'png';
  return `https://cdn.discordapp.com/banners/${discordId}/${bannerHash}.${ext}?size=600`;
}

const DISCORD_FLAG_MAP: [number, string][] = [
  [1 << 0, 'موظف ديسكورد (Staff)'],
  [1 << 1, 'شريك ديسكورد (Partner)'],
  [1 << 2, 'HypeSquad Events'],
  [1 << 3, 'صائد ثغرات (Bug Hunter 1)'],
  [1 << 6, 'HypeSquad Bravery'],
  [1 << 7, 'HypeSquad Brilliance'],
  [1 << 8, 'HypeSquad Balance'],
  [1 << 9, 'داعم مبكر (Early Supporter)'],
  [1 << 14, 'صائد ثغرات (Bug Hunter 2)'],
  [1 << 17, 'مطور بوت موثق مبكراً'],
  [1 << 18, 'مشرف معتمد'],
  [1 << 22, 'مطور نشط (Active Developer)'],
];

export function decodeDiscordFlags(publicFlags: number | undefined | null): string[] {
  if (!publicFlags || typeof publicFlags !== 'number') return [];
  return DISCORD_FLAG_MAP.filter(([bit]) => (publicFlags & bit) !== 0).map(([, label]) => label);
}

export function getPremiumTypeLabel(premiumType: number | undefined | null): string {
  switch (premiumType) {
    case 1:
      return 'Nitro Classic';
    case 2:
      return 'Nitro';
    case 3:
      return 'Nitro Basic';
    default:
      return 'لا يوجد';
  }
}

export function maskSecretValue(value: string, isSecret: boolean): string {
  if (!isSecret || !value) return value;
  if (value.length <= 6) return '••••••';
  return `${value.slice(0, 3)}••••••••${value.slice(-3)}`;
}

export function getDiscordAccountCreatedAtMs(discordId: string): number | null {
  if (!isValidDiscordSnowflake(discordId)) return null;
  try {
    const discordEpoch = 1420070400000n;
    return Number((BigInt(discordId) >> 22n) + discordEpoch);
  } catch {
    return null;
  }
}
