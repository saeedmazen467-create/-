import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendTrackedHash,
  findActiveDeviceOrIpBan,
  generateDeviceId,
  hashBanIdentifier,
  isValidDeviceId,
  normalizeClientIp,
  renderDeviceBannedHtml,
} from './deviceBan.ts';
import type { BanRecordDoc } from '../src/types/hosting.ts';

test('generateDeviceId produces valid 48-hex device IDs', () => {
  const id = generateDeviceId();
  assert.equal(isValidDeviceId(id), true);
  assert.equal(isValidDeviceId('short'), false);
  assert.equal(isValidDeviceId('ZZZZ' + id.slice(4)), false);
});

test('normalizeClientIp strips IPv4-mapped IPv6 and ignores loopback', () => {
  assert.equal(normalizeClientIp('::ffff:82.47.102.223'), '82.47.102.223');
  assert.equal(normalizeClientIp(' 203.0.113.5 '), '203.0.113.5');
  assert.equal(normalizeClientIp('127.0.0.1'), '');
  assert.equal(normalizeClientIp('::ffff:127.0.0.1'), '');
  assert.equal(normalizeClientIp('::1'), '');
  assert.equal(normalizeClientIp(''), '');
});

test('appendTrackedHash deduplicates and caps tracked hashes', () => {
  let list: string[] = [];
  for (let i = 0; i < 12; i += 1) {
    list = appendTrackedHash(list, `h${i}`, 10);
  }
  assert.equal(list.length, 10);
  assert.equal(list[0], 'h2');
  list = appendTrackedHash(list, 'h3', 10);
  assert.equal(list.length, 10);
  assert.equal(list[list.length - 1], 'h3');
});

test('findActiveDeviceOrIpBan matches active device or IP hash only', () => {
  const deviceHash = hashBanIdentifier('device', 'a'.repeat(48));
  const ipHash = hashBanIdentifier('ip', '203.0.113.7');
  const bans: BanRecordDoc[] = [
    {
      discordId: '111111111111111111',
      reason: 'إساءة استخدام',
      bannedBy: '985585138463289344',
      bannedAtMs: 1,
      active: true,
      deviceHashes: [deviceHash],
      ipHashes: [ipHash],
    },
    {
      discordId: '222222222222222222',
      reason: 'ملغى',
      bannedBy: '985585138463289344',
      bannedAtMs: 1,
      active: false,
      deviceHashes: [hashBanIdentifier('device', 'b'.repeat(48))],
    },
  ];
  assert.equal(findActiveDeviceOrIpBan(bans, deviceHash, '')?.matchedBy, 'device');
  assert.equal(findActiveDeviceOrIpBan(bans, '', ipHash)?.matchedBy, 'ip');
  assert.equal(findActiveDeviceOrIpBan(bans, hashBanIdentifier('device', 'b'.repeat(48)), ''), null);
  assert.equal(findActiveDeviceOrIpBan(bans, '', hashBanIdentifier('ip', '198.51.100.1')), null);
});

test('renderDeviceBannedHtml escapes HTML inside reason', () => {
  const html = renderDeviceBannedHtml('<script>alert(1)</script>');
  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), true);
});
