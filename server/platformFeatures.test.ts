import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAdminRevenueReport,
  checkBotStorageQuota,
  generateReferralCode,
  parseGithubRepoUrl,
  resolveSafeDbBackupPath,
  shouldRunScheduledRestart,
} from './platformFeatures.ts';
import { PLAN_CATALOG } from '../src/utils/hostingLogic.ts';
import type { BillingInvoiceDoc } from '../src/types/hosting.ts';

test('parseGithubRepoUrl accepts only https github.com owner/repo URLs', () => {
  assert.deepEqual(parseGithubRepoUrl('https://github.com/octocat/hello-world.git'), {
    owner: 'octocat',
    repo: 'hello-world',
    normalizedUrl: 'https://github.com/octocat/hello-world',
  });
  assert.equal(parseGithubRepoUrl('http://github.com/octocat/repo'), null);
  assert.equal(parseGithubRepoUrl('https://evil.com/octocat/repo'), null);
  assert.equal(parseGithubRepoUrl('https://127.0.0.1/a/b'), null);
});

test('resolveSafeDbBackupPath blocks path traversal filenames', () => {
  assert.equal(resolveSafeDbBackupPath('../store.json'), null);
  assert.equal(resolveSafeDbBackupPath('db-2026-12-31.json/../../x'), null);
  assert.equal(resolveSafeDbBackupPath('random.txt'), null);
});

test('checkBotStorageQuota enforces per-bot MB limits cleanly', () => {
  const ok = checkBotStorageQuota({
    existingFiles: [],
    incomingPath: 'bot.js',
    incomingContent: 'console.log(1);',
    maxStorageMb: 5,
  });
  assert.equal(ok.allowed, true);

  const big = checkBotStorageQuota({
    existingFiles: [],
    incomingPath: 'huge.js',
    incomingContent: 'x'.repeat(2 * 1024 * 1024 + 10),
    maxStorageMb: 50,
  });
  assert.equal(big.allowed, false);
});

test('generateReferralCode produces deterministic Q1-XXXXXX codes', () => {
  const a = generateReferralCode('985585138463289344');
  const b = generateReferralCode('985585138463289344');
  assert.equal(a, b);
  assert.match(a, /^Q1-[A-F0-9]{6}$/);
});

test('shouldRunScheduledRestart honors intervals cleanly', () => {
  const now = Date.UTC(2026, 11, 31, 1, 5, 0); // 04:05 Riyadh
  assert.equal(shouldRunScheduledRestart('off', 0, now), false);
  assert.equal(shouldRunScheduledRestart('every_6h', now - 5 * 3600_000, now), false);
  assert.equal(shouldRunScheduledRestart('every_6h', now - 7 * 3600_000, now), true);
  assert.equal(shouldRunScheduledRestart('daily_4am', now - 25 * 3600_000, now), true);
  assert.equal(shouldRunScheduledRestart('daily_4am', now - 2 * 3600_000, now), false);
});

test('buildAdminRevenueReport aggregates SAR totals and top plan accurately', () => {
  const now = Date.now();
  const invoices: BillingInvoiceDoc[] = [
    {
      id: '1',
      orderNumber: 'Q1-1',
      userId: '1',
      userDisplayName: 'A',
      userUsername: 'a',
      planId: 'pro',
      billingCycle: 'monthly',
      durationDays: 30,
      type: 'new',
      currency: 'SAR',
      amountCents: 5250,
      displayAmount: 52.5,
      creditApplied: 0,
      status: 'paid',
      provider: 'zero',
      invoiceUrl: '/x',
      createdAtMs: now,
      paidAtMs: now,
    },
    {
      id: '2',
      orderNumber: 'Q1-2',
      userId: '1',
      userDisplayName: 'A',
      userUsername: 'a',
      planId: 'pro',
      billingCycle: 'monthly',
      durationDays: 30,
      type: 'renew',
      currency: 'SAR',
      amountCents: 5250,
      displayAmount: 52.5,
      creditApplied: 0,
      status: 'paid',
      provider: 'zero',
      invoiceUrl: '/y',
      createdAtMs: now,
      paidAtMs: now,
    },
  ];
  const rep = buildAdminRevenueReport(invoices, PLAN_CATALOG, now);
  assert.equal(rep.totalSar, 105);
  assert.equal(rep.todaySar, 105);
  assert.equal(rep.paidCount, 2);
  assert.equal(rep.renewCount, 1);
  assert.equal(rep.topPlanId, 'pro');
});
