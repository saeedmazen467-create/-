import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDiscordInviteUrl,
  canCreateBot,
  calculateUpgradeDiffSar,
  detectLanguageFromPath,
  filterBots,
  formatRamMb,
  formatUptime,
  generateActivationCode,
  getCyclePriceSar,
  getDurationDaysForCycle,
  getPlanLimits,
  getPlanMonthlySar,
  getPlanYearlySar,
  getRemainingDays,
  isSubscriptionActive,
  isValidActivationCodeFormat,
  normalizeActivationCode,
  processConsoleCommand,
  validateBotName,
  validateEnvKey,
  validateFilePath,
} from './hostingLogic';
import type { DiscordBotDoc, PlanSpec, SubscriptionDoc } from '../types/hosting';

const NOW = 1_700_000_000_000;
const DAY_MS = 86_400_000;

function makeSub(overrides: Partial<SubscriptionDoc> = {}): SubscriptionDoc {
  return {
    userId: 'user_1',
    userEmail: 'test@example.com',
    displayName: 'Test User',
    planId: 'starter',
    status: 'active',
    maxBots: 2,
    maxRamMb: 1024,
    maxStorageMb: 5120,
    activatedByCode: 'MADAR-STR-ABCD-1234',
    startsAt: new Date(NOW - DAY_MS),
    expiresAt: new Date(NOW + 15 * DAY_MS),
    ...overrides,
  };
}

function makeBot(overrides: Partial<DiscordBotDoc> = {}): DiscordBotDoc {
  return {
    id: 'bot_1',
    ownerId: 'user_1',
    name: 'ShieldBot',
    description: 'بوت حماية السيرفر',
    runtime: 'nodejs20',
    template: 'moderation',
    status: 'online',
    clientId: '123456789012345678',
    startCommand: 'node index.js',
    ramLimitMb: 512,
    cpuLimitPct: 100,
    autoRestart: true,
    guildCount: 5,
    pingMs: 42,
    uptimeSeconds: 7200,
    lastStartedAtMs: NOW - 7200_000,
    ...overrides,
  };
}

test('isSubscriptionActive checks status and expiration accurately', () => {
  assert.equal(isSubscriptionActive(null, NOW), false);
  assert.equal(isSubscriptionActive(makeSub({ status: 'active' }), NOW), true);
  assert.equal(isSubscriptionActive(makeSub({ status: 'suspended' }), NOW), false);
  assert.equal(isSubscriptionActive(makeSub({ status: 'expired' }), NOW), false);
  assert.equal(isSubscriptionActive(makeSub({ expiresAt: new Date(NOW - 1000) }), NOW), false);
  assert.equal(isSubscriptionActive(makeSub({ expiresAt: { toMillis: () => NOW + 5000, seconds: 0 } }), NOW), true);
});

test('getRemainingDays rounds up positive days and returns 0 when expired', () => {
  assert.equal(getRemainingDays(null, NOW), 0);
  assert.equal(getRemainingDays(makeSub({ expiresAt: new Date(NOW - 1000) }), NOW), 0);
  assert.equal(getRemainingDays(makeSub({ expiresAt: new Date(NOW + 1.2 * DAY_MS) }), NOW), 2);
});

test('canCreateBot enforces subscription gate, bot limit, and RAM quota', () => {
  const active = makeSub({ maxBots: 2, maxRamMb: 1024 });
  assert.equal(canCreateBot(null, false, 0, 512, 0, NOW).allowed, false);
  assert.equal(canCreateBot(null, true, 10, 1024, 9000, NOW).allowed, true);
  assert.equal(canCreateBot(active, false, 1, 512, 512, NOW).allowed, true);
  assert.equal(canCreateBot(active, false, 2, 256, 512, NOW).allowed, false);
  assert.equal(canCreateBot(active, false, 1, 1024, 512, NOW).allowed, false);
  assert.equal(canCreateBot(active, false, 0, 64, 0, NOW).allowed, false);
});

test('plan limits and billing cycles match expected values', () => {
  assert.deepEqual(getPlanLimits('starter'), { maxBots: 2, maxRamMb: 1024, maxStorageMb: 5120, cpuLimitPct: 100 });
  assert.deepEqual(getPlanLimits('pro'), { maxBots: 6, maxRamMb: 4096, maxStorageMb: 20480, cpuLimitPct: 200 });
  assert.deepEqual(getPlanLimits('enterprise'), { maxBots: 20, maxRamMb: 16384, maxStorageMb: 102400, cpuLimitPct: 400 });
  assert.equal(getDurationDaysForCycle('monthly'), 30);
  assert.equal(getDurationDaysForCycle('quarterly'), 90);
  assert.equal(getDurationDaysForCycle('yearly'), 365);
});

test('activation code generation and normalization', () => {
  const code = generateActivationCode('pro', () => 0.1);
  assert.match(code, /^MADAR-PRO-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.equal(isValidActivationCodeFormat(code), true);
  assert.equal(normalizeActivationCode(' madar-pro-1234-5678 '), 'MADAR-PRO-1234-5678');
  assert.equal(isValidActivationCodeFormat('ab'), false);
  assert.equal(isValidActivationCodeFormat('MADAR_BAD$CODE'), false);
});

test('validators catch invalid names, env keys, and unsafe file paths', () => {
  assert.equal(validateBotName('A') !== null, true);
  assert.equal(validateBotName('Alpha Bot'), null);
  assert.equal(validateEnvKey('DISCORD_TOKEN'), null);
  assert.equal(validateEnvKey('discord_token') !== null, true);
  assert.equal(validateEnvKey('123ABC') !== null, true);
  assert.equal(validateFilePath('src/index.js'), null);
  assert.equal(validateFilePath('../secrets.env') !== null, true);
  assert.equal(validateFilePath('/etc/passwd') !== null, true);
});

test('formatting, invite URLs, language detection, and bot filtering', () => {
  assert.equal(formatRamMb(512), '512 MB');
  assert.equal(formatRamMb(4096), '4 GB');
  assert.equal(formatUptime(90061), '1ي 1س');
  assert.equal(detectLanguageFromPath('bot.py'), 'python');
  assert.equal(detectLanguageFromPath('config.json'), 'json');
  assert.equal(buildDiscordInviteUrl('12345'), null);
  assert.equal(
    buildDiscordInviteUrl('123456789012345678'),
    'https://discord.com/api/oauth2/authorize?client_id=123456789012345678&permissions=8&scope=bot%20applications.commands',
  );

  const list = [
    makeBot({ id: '1', name: 'ShieldBot', status: 'online' }),
    makeBot({ id: '2', name: 'MusicWave', status: 'offline', runtime: 'python312' }),
  ];
  assert.equal(filterBots(list, '', 'all').length, 2);
  assert.equal(filterBots(list, '', 'online').length, 1);
  assert.equal(filterBots(list, 'python', 'all')[0].id, '2');
  assert.equal(filterBots(list, 'music', 'online').length, 0);
});

test('console command processor returns expected state transitions', () => {
  const bot = makeBot({ status: 'offline' });
  assert.equal(processConsoleCommand('start', bot).nextStatus, 'online');
  assert.equal(processConsoleCommand('stop', makeBot({ status: 'online' })).nextStatus, 'offline');
  assert.equal(processConsoleCommand('clear', bot).shouldClear, true);
  assert.equal(processConsoleCommand('ping', bot).level, 'warn');
  assert.equal(processConsoleCommand('ping', makeBot({ status: 'online' })).level, 'info');
});

test('SAR plan pricing helpers return exact SAR values and fall back to USD conversion', () => {
  const starterSar: PlanSpec = {
    id: 'starter',
    nameAr: 'بداية',
    audienceAr: 'للبدء',
    priceMonthlyUsd: 10,
    priceYearlyUsd: 100,
    priceMonthlySar: 25,
    priceYearlySar: 250,
    maxBots: 2,
    maxRamMb: 1024,
    maxStorageMb: 5120,
    cpuLimitPct: 100,
    backupFrequencyAr: 'أسبوعي',
    supportLevelAr: 'تذاكر',
  };
  const proSar: PlanSpec = {
    ...starterSar,
    id: 'pro',
    nameAr: 'احترافي',
    priceMonthlyUsd: 20,
    priceYearlyUsd: 200,
    priceMonthlySar: 55,
    priceYearlySar: 550,
    maxBots: 6,
  };
  const legacyPlan: PlanSpec = {
    ...starterSar,
    priceMonthlySar: undefined,
    priceYearlySar: undefined,
  };

  assert.equal(getPlanMonthlySar(starterSar), 25);
  assert.equal(getPlanYearlySar(starterSar), 250);
  assert.equal(getCyclePriceSar(starterSar, 'monthly'), 25);
  assert.equal(getCyclePriceSar(starterSar, 'quarterly'), 75);
  assert.equal(getCyclePriceSar(starterSar, 'yearly'), 250);

  // Legacy plan without explicit SAR fields falls back to USD * rate
  assert.equal(getPlanMonthlySar(legacyPlan, 3.75), 37.5);
  assert.equal(getPlanYearlySar(legacyPlan, 3.75), 375);

  const sub = makeSub({ planId: 'starter', expiresAt: new Date(NOW + 15 * DAY_MS) });
  const diff = calculateUpgradeDiffSar(sub, starterSar, proSar, 3.75, NOW);
  assert.equal(diff.remainingDays, 15);
  assert.equal(diff.fullPrice, 55);
  assert.equal(diff.creditApplied, 12.5);
  assert.equal(diff.payAmount, 15);
});

