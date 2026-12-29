import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canAccessDashboard,
  canRemoveStaff,
  decodeDiscordFlags,
  formatDiscordAvatarUrl,
  formatDiscordBannerUrl,
  getDiscordAccountCreatedAtMs,
  getPremiumTypeLabel,
  hasActiveSubRecord,
  isBannedUser,
  isOwnerDiscordId,
  isStaffOrOwner,
  isValidDiscordSnowflake,
  maskSecretValue,
  OWNER_DISCORD_ID,
} from './accessControl.ts';

test('OWNER_DISCORD_ID is locked to 985585138463289344', () => {
  assert.equal(OWNER_DISCORD_ID, '985585138463289344');
  assert.equal(isOwnerDiscordId('985585138463289344'), true);
  assert.equal(isOwnerDiscordId(' 985585138463289344 '), true);
  assert.equal(isOwnerDiscordId('123456789012345678'), false);
  assert.equal(isOwnerDiscordId(null), false);
});

test('isStaffOrOwner grants admin panel only to owner and added staff IDs', () => {
  const staff = [{ discordId: '111111111111111111' }];
  assert.equal(isStaffOrOwner('985585138463289344', staff), true);
  assert.equal(isStaffOrOwner('111111111111111111', staff), true);
  assert.equal(isStaffOrOwner('222222222222222222', staff), false);
});

test('canRemoveStaff enforces owner-only control and protects owner ID', () => {
  assert.equal(canRemoveStaff('111111111111111111', '985585138463289344').allowed, true);
  assert.equal(canRemoveStaff('985585138463289344', '985585138463289344').allowed, false);
  assert.equal(canRemoveStaff('222222222222222222', '111111111111111111').allowed, false);
});

test('isBannedUser blocks banned users and never bans owner', () => {
  const bans = [
    { discordId: '333333333333333333', active: true },
    { discordId: '985585138463289344', active: true },
    { discordId: '444444444444444444', active: false },
  ];
  assert.equal(isBannedUser('333333333333333333', bans), true);
  assert.equal(isBannedUser('985585138463289344', bans), false);
  assert.equal(isBannedUser('444444444444444444', bans), false);
});

test('hasActiveSubRecord checks status and expiry timestamp', () => {
  const now = 1_700_000_000_000;
  assert.equal(hasActiveSubRecord({ status: 'active', expiresAtMs: now + 60_000 }, now), true);
  assert.equal(hasActiveSubRecord({ status: 'active', expiresAtMs: now - 10 }, now), false);
  assert.equal(hasActiveSubRecord({ status: 'suspended', expiresAtMs: now + 60_000 }, now), false);
  assert.equal(hasActiveSubRecord({ status: 'expired', expiresAtMs: now + 60_000 }, now), false);
  assert.equal(hasActiveSubRecord(null, now), false);
});

test('canAccessDashboard enforces bans over staff and subscriptions', () => {
  const now = 1_700_000_000_000;
  const staff = [{ discordId: '111111111111111111' }];
  const bans = [{ discordId: '111111111111111111', active: true }];

  assert.equal(
    canAccessDashboard({
      discordId: '111111111111111111',
      staffList: staff,
      bans,
      subscription: { status: 'active', expiresAtMs: now + 99999 },
      nowMs: now,
    }).reason,
    'banned',
  );
  assert.equal(
    canAccessDashboard({
      discordId: '985585138463289344',
      staffList: staff,
      bans,
      subscription: null,
      nowMs: now,
    }).allowed,
    true,
  );
  assert.equal(
    canAccessDashboard({
      discordId: '555555555555555555',
      staffList: staff,
      bans,
      subscription: null,
      nowMs: now,
    }).reason,
    'no_subscription',
  );
});

test('Discord snowflake, CDN avatar/banner, flags, and masking helpers', () => {
  assert.equal(isValidDiscordSnowflake('985585138463289344'), true);
  assert.equal(isValidDiscordSnowflake('abc123'), false);
  assert.equal(isValidDiscordSnowflake('12345'), false);

  assert.match(formatDiscordAvatarUrl('985585138463289344', 'a_abc123'), /\.gif\?size=256$/);
  assert.match(formatDiscordAvatarUrl('985585138463289344', 'xyz789'), /\.png\?size=256$/);
  assert.match(formatDiscordAvatarUrl('985585138463289344', null, '0'), /embed\/avatars\/\d+\.png$/);
  assert.equal(formatDiscordBannerUrl('985585138463289344', null), null);
  assert.match(formatDiscordBannerUrl('985585138463289344', 'ban1') || '', /banners\/985585138463289344\/ban1\.png/);

  const flags = decodeDiscordFlags((1 << 6) | (1 << 22));
  assert.ok(flags.includes('HypeSquad Bravery'));
  assert.ok(flags.includes('مطور نشط (Active Developer)'));
  assert.equal(getPremiumTypeLabel(2), 'Nitro');
  assert.equal(getPremiumTypeLabel(0), 'لا يوجد');
  assert.equal(maskSecretValue('MTIxNDk5999999ABC', true), 'MTI••••••••ABC');
  assert.ok((getDiscordAccountCreatedAtMs('985585138463289344') || 0) > 1600000000000);
});
