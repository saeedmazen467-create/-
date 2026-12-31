import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  convertUsdToBillingAmount,
  createInvoiceAccessToken,
  extractZeroPaylinkResult,
  isValidCheckoutRedirectUrl,
  isZeroOrderListPaidForInvoice,
  isZeroPaylinkStatusPaid,
  renderInvoiceHtml,
  verifyInvoiceAccessToken,
  verifySimpleSecretToken,
  verifyStripeWebhookSignature,
} from './paymentGateway.ts';
import {
  calculateUpgradeDiff,
  generateOrderNumber,
  PLAN_CATALOG,
} from '../src/utils/hostingLogic.ts';
import type { BillingInvoiceDoc, SubscriptionDoc } from '../src/types/hosting.ts';

test('invoice access tokens verify matching invoice IDs only', () => {
  const tok = createInvoiceAccessToken('inv-123');
  assert.equal(verifyInvoiceAccessToken('inv-123', tok), true);
  assert.equal(verifyInvoiceAccessToken('inv-999', tok), false);
  assert.equal(verifyInvoiceAccessToken('inv-123', 'bad-token'), false);
});

test('convertUsdToBillingAmount handles USD and SAR accurately', () => {
  const usd = convertUsdToBillingAmount(14, 'USD');
  assert.equal(usd.displayAmount, 14);
  assert.equal(usd.amountCents, 1400);

  const sar = convertUsdToBillingAmount(10, 'SAR');
  assert.equal(sar.displayAmount, 37.5);
  assert.equal(sar.amountCents, 3750);
});

test('extractZeroPaylinkResult parses top-level and nested Zero paylink responses', () => {
  assert.deepEqual(
    extractZeroPaylinkResult({
      id: 'pl_8K2LqE9d',
      url: 'https://zero.com.sa/paylink/8K2LqE9d',
      status: 'active',
    }),
    { id: 'pl_8K2LqE9d', url: 'https://zero.com.sa/paylink/8K2LqE9d' },
  );
  assert.deepEqual(
    extractZeroPaylinkResult({
      data: {
        paylink_id: 'pl_999',
        payment_url: 'https://00pays.com/paylink/999',
      },
    }),
    { id: 'pl_999', url: 'https://00pays.com/paylink/999' },
  );
  assert.deepEqual(
    extractZeroPaylinkResult({
      data: {
        data: {
          id: 'pl_camel',
          shortUrl: 'https://00pays.com/p/abc',
        },
      },
    }),
    { id: 'pl_camel', url: 'https://00pays.com/p/abc' },
  );
  assert.deepEqual(
    extractZeroPaylinkResult({ id: 'pl_slug', slug: 'my-order-49' }, 'https://00pays.com/api/v1'),
    { id: 'pl_slug', url: 'https://00pays.com/paylink/my-order-49' },
  );
  assert.deepEqual(
    extractZeroPaylinkResult({ id: 'pl_rel', url: '/paylink/rel-1' }, 'https://zero.com.sa/api/v1'),
    { id: 'pl_rel', url: 'https://zero.com.sa/paylink/rel-1' },
  );
  assert.equal(
    extractZeroPaylinkResult({ id: 'pl_proto_rel', url: '//evil.com/pay' }),
    null,
  );
  assert.equal(
    extractZeroPaylinkResult({ id: 'pl_bad', url: 'javascript:alert(1)' }),
    null,
  );
});

test('isZeroPaylinkStatusPaid checks paid status and minimum expected SAR amount', () => {
  assert.equal(isZeroPaylinkStatusPaid({ status: 'active', amount: 26.25 }, 26.25), false);
  assert.equal(isZeroPaylinkStatusPaid({ status: 'paid', amount: 26.25 }, 26.25), true);
  assert.equal(isZeroPaylinkStatusPaid({ status: 'delivered', amount: 5 }, 5), true);
  assert.equal(isZeroPaylinkStatusPaid({ data: { payment_status: 'completed', amount: 10 } }, 26.25), false);
  assert.equal(isZeroPaylinkStatusPaid({ data: { paid: true, amount: 30 } }, 26.25), true);
  assert.equal(isZeroPaylinkStatusPaid({ data: { paid_count: 1, total_revenue: 5 } }, 5), true);
  assert.equal(isZeroPaylinkStatusPaid({ data: { paid_count: 1, total_revenue: 2 } }, 5), false);
});

test('isZeroOrderListPaidForInvoice matches order number with paid/delivered status and valid amount', () => {
  const payload = {
    orders: [
      { id: 'SAUK8619907', title: 'Q1 Host - Q1-20261231-P3MS', status: 'delivered', total: 5 },
      { id: 'SAUK1111111', title: 'Q1 Host - Q1-20261231-ABCD', status: 'pending', total: 50 },
    ],
  };
  assert.equal(isZeroOrderListPaidForInvoice(payload, 'Q1-20261231-P3MS', 5), true);
  assert.equal(isZeroOrderListPaidForInvoice(payload, 'Q1-20261231-P3MS', 50), false);
  assert.equal(isZeroOrderListPaidForInvoice(payload, 'Q1-20261231-ABCD', 50), false);
});

test('verifyStripeWebhookSignature validates fresh HMAC signatures', () => {
  const secret = 'whsec_test_123';
  const body = Buffer.from('{"type":"checkout.session.completed"}', 'utf8');
  const t = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', secret).update(`${t}.${body.toString('utf8')}`).digest('hex');
  assert.equal(verifyStripeWebhookSignature(body, `t=${t},v1=${sig}`, secret), true);
  assert.equal(verifyStripeWebhookSignature(body, `t=${t},v1=${'0'.repeat(64)}`, secret), false);
  assert.equal(verifyStripeWebhookSignature(body, `t=${t - 600},v1=${sig}`, secret), false);
});

test('verifySimpleSecretToken checks exact match', () => {
  assert.equal(verifySimpleSecretToken('abc', 'abc'), true);
  assert.equal(verifySimpleSecretToken('abc', 'def'), false);
  assert.equal(verifySimpleSecretToken('', 'abc'), false);
});

test('isValidCheckoutRedirectUrl allows only http/https', () => {
  assert.equal(isValidCheckoutRedirectUrl('https://checkout.stripe.com/c/pay/123'), true);
  assert.equal(isValidCheckoutRedirectUrl('javascript:alert(1)'), false);
  assert.equal(isValidCheckoutRedirectUrl('data:text/html,hi'), false);
});

test('calculateUpgradeDiff charges only prorated price difference for remaining days', () => {
  const now = 1_700_000_000_000;
  const sub: SubscriptionDoc = {
    userId: '1',
    userEmail: '',
    displayName: 'User',
    planId: 'starter',
    status: 'active',
    maxBots: 2,
    maxRamMb: 1024,
    maxStorageMb: 5120,
    activatedByCode: 'TEST',
    startsAt: now - 15 * 86400_000,
    expiresAt: now + 15 * 86400_000,
  };
  const diff = calculateUpgradeDiff(sub, PLAN_CATALOG.starter, PLAN_CATALOG.pro, now);
  assert.equal(diff.remainingDays, 15);
  assert.equal(diff.creditApplied, 3);
  assert.equal(diff.payAmount, 4);
});

test('generateOrderNumber follows Q1-YYYYMMDD-XXXX format', () => {
  const order = generateOrderNumber(Date.UTC(2026, 11, 30));
  assert.match(order, /^Q1-20261230-[A-Z2-9]{4}$/);
});

test('renderInvoiceHtml escapes untrusted names', () => {
  const inv: BillingInvoiceDoc = {
    id: 'inv-1',
    orderNumber: 'Q1-20261230-ABCD',
    userId: '111111111111111111',
    userDisplayName: '<script>x</script>',
    userUsername: 'tester',
    planId: 'pro',
    billingCycle: 'monthly',
    durationDays: 30,
    type: 'new',
    currency: 'USD',
    amountCents: 1400,
    displayAmount: 14,
    creditApplied: 0,
    status: 'paid',
    provider: 'stripe',
    invoiceUrl: '/api/invoices/inv-1',
    createdAtMs: Date.now(),
    paidAtMs: Date.now(),
  };
  const html = renderInvoiceHtml({
    invoice: inv,
    planNameAr: 'احترافي',
    appUrl: 'https://q1host.duckdns.org',
  });
  assert.equal(html.includes('<script>x</script>'), false);
  assert.equal(html.includes('&lt;script&gt;x&lt;/script&gt;'), true);
});
