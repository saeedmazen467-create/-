import crypto from 'node:crypto';
import type { BillingInvoiceDoc, PaymentProviderName, PlanSpec } from '../src/types/hosting.ts';

const INVOICE_TOKEN_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');

function getInvoiceSigningSecret(): string {
  return (
    process.env['PAYMENT_WEBHOOK_SECRET'] ||
    process.env['STRIPE_SECRET_KEY'] ||
    process.env['MOYASAR_SECRET_KEY'] ||
    process.env['DISCORD_CLIENT_SECRET'] ||
    INVOICE_TOKEN_FALLBACK_SECRET
  );
}

export function createInvoiceAccessToken(invoiceId: string): string {
  return crypto
    .createHmac('sha256', getInvoiceSigningSecret())
    .update(`invoice:${invoiceId}`, 'utf8')
    .digest('hex')
    .slice(0, 32);
}

export function verifyInvoiceAccessToken(invoiceId: string, token: string | undefined): boolean {
  if (!token || typeof token !== 'string' || !/^[a-f0-9]{32}$/i.test(token)) return false;
  const expected = Buffer.from(createInvoiceAccessToken(invoiceId), 'utf8');
  const actual = Buffer.from(token.toLowerCase(), 'utf8');
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

export function getPaymentCurrency(): 'USD' | 'SAR' {
  const raw = String(process.env['PAYMENT_CURRENCY'] || 'SAR').trim().toUpperCase();
  return raw === 'USD' ? 'USD' : 'SAR';
}

export function getUsdToSarRate(): number {
  const raw = Number(process.env['USD_TO_SAR_RATE'] || '3.75');
  return Number.isFinite(raw) && raw > 0 ? raw : 3.75;
}

export function convertUsdToBillingAmount(usdAmount: number, currency: 'USD' | 'SAR'): {
  displayAmount: number;
  amountCents: number;
} {
  const safeUsd = Math.max(0.5, Number(usdAmount) || 0);
  const display =
    currency === 'SAR'
      ? Math.round(safeUsd * getUsdToSarRate() * 100) / 100
      : Math.round(safeUsd * 100) / 100;
  return {
    displayAmount: display,
    amountCents: Math.max(100, Math.round(display * 100)),
  };
}

export function getConfiguredPaymentProvider(): PaymentProviderName | null {
  const explicit = String(process.env['PAYMENT_PROVIDER'] || '').trim().toLowerCase();
  if (explicit === 'zero' && process.env['ZERO_API_KEY']?.trim()) return 'zero';
  if (explicit === 'moyasar' && process.env['MOYASAR_SECRET_KEY']?.trim()) return 'moyasar';
  if (explicit === 'stripe' && process.env['STRIPE_SECRET_KEY']?.trim()) return 'stripe';
  if (process.env['ZERO_API_KEY']?.trim()) return 'zero';
  if (process.env['MOYASAR_SECRET_KEY']?.trim()) return 'moyasar';
  if (process.env['STRIPE_SECRET_KEY']?.trim()) return 'stripe';
  return null;
}

export function getZeroApiBaseUrl(): string {
  const raw = String(process.env['ZERO_API_BASE_URL'] || 'https://zero.com.sa/api/v1').trim();
  return raw.replace(/\/+$/, '');
}

export function extractZeroPaylinkResult(payload: unknown): { id: string; url: string } | null {
  if (!payload || typeof payload !== 'object') return null;
  const root = payload as Record<string, unknown>;
  const nested = root['data'] && typeof root['data'] === 'object' ? (root['data'] as Record<string, unknown>) : null;
  const paylinkObj =
    root['paylink'] && typeof root['paylink'] === 'object'
      ? (root['paylink'] as Record<string, unknown>)
      : nested?.['paylink'] && typeof nested['paylink'] === 'object'
        ? (nested['paylink'] as Record<string, unknown>)
        : null;
  const candidate = paylinkObj || nested || root;
  const rawId = candidate['id'] ?? candidate['paylink_id'] ?? root['id'] ?? '';
  const rawUrl =
    candidate['url'] ??
    candidate['payment_url'] ??
    candidate['checkout_url'] ??
    candidate['link'] ??
    root['url'] ??
    root['payment_url'] ??
    '';
  const id = typeof rawId === 'string' || typeof rawId === 'number' ? String(rawId).trim() : '';
  const url = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!id || !isValidCheckoutRedirectUrl(url)) return null;
  return { id, url };
}

export function isZeroPaylinkStatusPaid(payload: unknown, expectedAmountDisplay: number): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const root = payload as Record<string, unknown>;
  const nested = root['data'] && typeof root['data'] === 'object' ? (root['data'] as Record<string, unknown>) : null;
  const target = nested || root;

  const statusVal = String(
    target['payment_status'] ?? target['status'] ?? root['payment_status'] ?? root['status'] ?? '',
  )
    .trim()
    .toLowerCase();
  const isPaidFlag =
    target['paid'] === true ||
    root['paid'] === true ||
    ['paid', 'completed', 'succeeded', 'captured', 'success'].includes(statusVal);

  if (!isPaidFlag) return false;

  const rawAmount = target['amount'] ?? target['total'] ?? target['amount_paid'];
  if (rawAmount !== undefined && rawAmount !== null && Number.isFinite(Number(rawAmount))) {
    const num = Number(rawAmount);
    // Zero paylinks normally express amount in SAR (e.g. 26.25), allow tiny rounding tolerance
    if (num > 0 && num + 0.05 < expectedAmountDisplay) {
      return false;
    }
  }
  return true;
}

export function isValidCheckoutRedirectUrl(url: string | undefined): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export interface CreateCheckoutResult {
  provider: PaymentProviderName;
  providerPaymentId: string;
  checkoutUrl: string;
}

async function fetchZeroApi(path: string, init: RequestInit): Promise<Response> {
  const apiKey = process.env['ZERO_API_KEY']!.trim();
  const baseUrl = getZeroApiBaseUrl();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
    ...((init.headers as Record<string, string> | undefined) || {}),
  };
  let res = await fetch(`${baseUrl}${path}`, { ...init, headers });
  // Some Zero accounts expose store-scoped routes under /dashboard/:storeId/paylinks
  const storeId = String(process.env['ZERO_STORE_ID'] || '').trim();
  if (res.status === 404 && storeId && path.startsWith('/paylinks')) {
    const storePath = `/dashboard/${encodeURIComponent(storeId)}${path}`;
    res = await fetch(`${baseUrl}${storePath}`, { ...init, headers });
  }
  return res;
}

export async function createProviderCheckout(params: {
  invoice: BillingInvoiceDoc;
  description: string;
  appUrl: string;
}): Promise<CreateCheckoutResult | null> {
  const provider = getConfiguredPaymentProvider();
  if (!provider) return null;

  const { invoice, description, appUrl } = params;
  const cleanAppUrl = appUrl.replace(/\/+$/, '');
  const signedToken = createInvoiceAccessToken(invoice.id);
  const successUrl = `${cleanAppUrl}/api/payments/verify?invoice=${encodeURIComponent(invoice.id)}&t=${signedToken}`;
  const cancelUrl = `${cleanAppUrl}/?billing=cancelled&order=${encodeURIComponent(invoice.orderNumber)}`;

  if (provider === 'zero') {
    const body = {
      title: `Q1 Host - ${invoice.orderNumber}`.slice(0, 120),
      description: description.slice(0, 240),
      amount: invoice.displayAmount,
      currency: invoice.currency,
      success_url: successUrl,
      cancel_url: cancelUrl,
      back_url: cancelUrl,
      callback_url: `${cleanAppUrl}/api/payments/webhook?invoice=${encodeURIComponent(invoice.id)}&t=${signedToken}`,
      metadata: {
        invoice_id: invoice.id,
        order_number: invoice.orderNumber,
        user_id: invoice.userId,
      },
    };
    const res = await fetchZeroApi('/paylinks', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    if (!res.ok) {
      const msg =
        parsed && typeof parsed === 'object'
          ? String(
              (parsed as Record<string, unknown>)['message'] ||
                (parsed as Record<string, unknown>)['error'] ||
                '',
            )
          : '';
      throw new Error(msg || `تعذر إنشاء رابط دفع من متجر Zero (${res.status}).`);
    }
    const result = extractZeroPaylinkResult(parsed);
    if (!result) {
      throw new Error('استجابة متجر Zero لم تتضمن رابط دفع صالح.');
    }
    return {
      provider: 'zero',
      providerPaymentId: result.id,
      checkoutUrl: result.url,
    };
  }

  if (provider === 'moyasar') {
    const secret = process.env['MOYASAR_SECRET_KEY']!.trim();
    const authHeader = `Basic ${Buffer.from(`${secret}:`).toString('base64')}`;
    const res = await fetch('https://api.moyasar.com/v1/invoices', {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: invoice.amountCents,
        currency: invoice.currency,
        description: description.slice(0, 200),
        callback_url: `${cleanAppUrl}/api/payments/webhook?invoice=${encodeURIComponent(invoice.id)}&t=${signedToken}`,
        back_url: cancelUrl,
        success_url: successUrl,
        metadata: {
          invoice_id: invoice.id,
          order_number: invoice.orderNumber,
          user_id: invoice.userId,
        },
      }),
    });
    const data = (await res.json()) as { id?: string; url?: string; message?: string };
    if (!res.ok || !data.id || !isValidCheckoutRedirectUrl(data.url)) {
      throw new Error(data.message || 'تعذر إنشاء رابط دفع عبر Moyasar.');
    }
    return {
      provider: 'moyasar',
      providerPaymentId: data.id,
      checkoutUrl: data.url,
    };
  }

  // Stripe Checkout Session (form-urlencoded REST call, no extra package required)
  const secret = process.env['STRIPE_SECRET_KEY']!.trim();
  const body = new URLSearchParams({
    mode: 'payment',
    success_url: successUrl,
    cancel_url: cancelUrl,
    'line_items[0][quantity]': '1',
    'line_items[0][price_data][currency]': invoice.currency.toLowerCase(),
    'line_items[0][price_data][unit_amount]': String(invoice.amountCents),
    'line_items[0][price_data][product_data][name]': description.slice(0, 120),
    'metadata[invoice_id]': invoice.id,
    'metadata[order_number]': invoice.orderNumber,
    'metadata[user_id]': invoice.userId,
    client_reference_id: invoice.id,
  });

  const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secret}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  });
  const data = (await res.json()) as { id?: string; url?: string; error?: { message?: string } };
  if (!res.ok || !data.id || !isValidCheckoutRedirectUrl(data.url)) {
    throw new Error(data.error?.message || 'تعذر إنشاء رابط دفع عبر Stripe.');
  }
  return {
    provider: 'stripe',
    providerPaymentId: data.id,
    checkoutUrl: data.url,
  };
}

/**
 * Re-queries the payment provider API directly on the server to confirm an invoice
 * is actually paid before activating or renewing any subscription.
 */
export async function verifyProviderInvoicePaid(invoice: BillingInvoiceDoc): Promise<boolean> {
  if (!invoice.providerPaymentId) return false;

  if (invoice.provider === 'zero') {
    const apiKey = process.env['ZERO_API_KEY']?.trim();
    if (!apiKey) return false;
    const res = await fetchZeroApi(`/paylinks/${encodeURIComponent(invoice.providerPaymentId)}`, {
      method: 'GET',
    });
    if (!res.ok) return false;
    const data = (await res.json()) as unknown;
    return isZeroPaylinkStatusPaid(data, invoice.displayAmount);
  }

  if (invoice.provider === 'moyasar') {
    const secret = process.env['MOYASAR_SECRET_KEY']?.trim();
    if (!secret) return false;
    const authHeader = `Basic ${Buffer.from(`${secret}:`).toString('base64')}`;
    const res = await fetch(
      `https://api.moyasar.com/v1/invoices/${encodeURIComponent(invoice.providerPaymentId)}`,
      { headers: { Authorization: authHeader } },
    );
    if (!res.ok) return false;
    const data = (await res.json()) as { status?: string; amount?: number; currency?: string };
    return (
      data.status === 'paid' &&
      Number(data.amount) >= invoice.amountCents &&
      String(data.currency || '').toUpperCase() === invoice.currency
    );
  }

  if (invoice.provider === 'stripe') {
    const secret = process.env['STRIPE_SECRET_KEY']?.trim();
    if (!secret) return false;
    const res = await fetch(
      `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(invoice.providerPaymentId)}`,
      { headers: { Authorization: `Bearer ${secret}` } },
    );
    if (!res.ok) return false;
    const data = (await res.json()) as { payment_status?: string; amount_total?: number; currency?: string };
    return (
      data.payment_status === 'paid' &&
      Number(data.amount_total) >= invoice.amountCents &&
      String(data.currency || '').toUpperCase() === invoice.currency
    );
  }

  return false;
}

export function verifyStripeWebhookSignature(
  rawBody: Buffer,
  sigHeader: string | undefined,
  secret: string,
): boolean {
  if (!sigHeader || !secret) return false;
  const parts = Object.fromEntries(
    sigHeader.split(',').map((kv) => {
      const idx = kv.indexOf('=');
      return idx > 0 ? [kv.slice(0, idx).trim(), kv.slice(idx + 1).trim()] : ['', ''];
    }),
  );
  const timestamp = parts['t'];
  const v1 = parts['v1'];
  if (!timestamp || !v1 || !/^\d+$/.test(timestamp)) return false;
  const tsMs = Number(timestamp) * 1000;
  if (Math.abs(Date.now() - tsMs) > 5 * 60 * 1000) return false;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody.toString('utf8')}`, 'utf8')
    .digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(v1, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function verifySimpleSecretToken(
  incoming: string | undefined,
  expected: string | undefined,
): boolean {
  if (!incoming || !expected) return false;
  const a = Buffer.from(incoming, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderInvoiceHtml(params: {
  invoice: BillingInvoiceDoc;
  planNameAr: string;
  previousPlanNameAr?: string;
  planSpec?: PlanSpec;
  appUrl: string;
}): string {
  const { invoice, planNameAr, previousPlanNameAr, appUrl } = params;
  const statusLabel =
    invoice.status === 'paid'
      ? 'مدفوعة ومفعّلة'
      : invoice.status === 'failed'
        ? 'فشل الدفع'
        : invoice.status === 'expired'
          ? 'منتهية'
          : 'بانتظار السداد';
  const statusColor =
    invoice.status === 'paid'
      ? '#34D399'
      : invoice.status === 'failed' || invoice.status === 'expired'
        ? '#F87171'
        : '#FBBF24';
  const typeLabel =
    invoice.type === 'wallet_topup'
      ? 'شحن رصيد المحفظة'
      : invoice.type === 'upgrade'
        ? `ترقية باقة${previousPlanNameAr ? ` (${previousPlanNameAr} ← ${planNameAr})` : ''}`
        : invoice.type === 'renew'
          ? 'تجديد اشتراك'
          : 'اشتراك جديد';
  const createdStr = new Date(invoice.createdAtMs).toLocaleString('ar-SA');
  const paidStr = invoice.paidAtMs ? new Date(invoice.paidAtMs).toLocaleString('ar-SA') : '—';
  const expiresStr = invoice.targetExpiresAtMs
    ? new Date(invoice.targetExpiresAtMs).toLocaleDateString('ar-SA')
    : '—';
  const currencySymbol = invoice.currency === 'SAR' ? 'ر.س' : '$';
  const safeCheckoutUrl = isValidCheckoutRedirectUrl(invoice.checkoutUrl)
    ? escapeHtml(invoice.checkoutUrl)
    : '';
  const safeAppUrl = isValidCheckoutRedirectUrl(appUrl) ? escapeHtml(appUrl) : '/';

  return `<!doctype html>
<html lang="ar" dir="rtl">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>فاتورة ${escapeHtml(invoice.orderNumber)} — Q1 Host</title>
    <style>
      * { box-sizing: border-box; }
      body {
        margin: 0;
        padding: 24px 16px;
        background: #070A0F;
        color: #E2E8F0;
        font-family: system-ui, -apple-system, 'Segoe UI', Tahoma, Arial, sans-serif;
      }
      .wrap {
        max-width: 680px;
        margin: 0 auto;
        background: #11151E;
        border: 1px solid #1E2534;
        border-radius: 16px;
        overflow: hidden;
      }
      .head {
        padding: 24px;
        border-bottom: 1px solid #1E2534;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }
      .brand { font-size: 20px; font-weight: 800; color: #FFFFFF; direction: ltr; }
      .badge {
        padding: 6px 12px;
        border-radius: 8px;
        font-size: 12px;
        font-weight: 700;
        border: 1px solid ${statusColor}55;
        background: ${statusColor}18;
        color: ${statusColor};
      }
      .body { padding: 24px; }
      .grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
        gap: 14px;
        margin-bottom: 20px;
      }
      .cell {
        padding: 12px 14px;
        background: #0A0D12;
        border: 1px solid #1E2534;
        border-radius: 10px;
      }
      .label { font-size: 11px; color: #94A3B8; margin-bottom: 4px; }
      .val { font-size: 14px; font-weight: 700; color: #FFFFFF; }
      .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; direction: ltr; display: inline-block; }
      table { width: 100%; border-collapse: collapse; margin-top: 12px; }
      th, td { padding: 12px 10px; border-bottom: 1px solid #1E2534; text-align: right; font-size: 13px; }
      th { color: #94A3B8; font-weight: 500; }
      .total { font-size: 18px; font-weight: 800; color: #38BDF8; }
      .actions {
        margin-top: 24px;
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        justify-content: flex-end;
      }
      .btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 10px 18px;
        border-radius: 10px;
        font-size: 13px;
        font-weight: 700;
        text-decoration: none;
        cursor: pointer;
        border: 1px solid #2A3548;
        background: #171E2B;
        color: #FFFFFF;
      }
      .btn-primary {
        background: #2563EB;
        border-color: #2563EB;
      }
      @media print {
        body { background: #FFFFFF; color: #0F172A; }
        .wrap { border: 1px solid #CBD5E1; background: #FFFFFF; }
        .cell { background: #F8FAFC; border-color: #E2E8F0; }
        .val, .brand { color: #0F172A; }
        .actions { display: none; }
      }
    </style>
  </head>
  <body>
    <main class="wrap">
      <div class="head">
        <div>
          <div class="brand">Q1 Host</div>
          <div style="font-size:12px;color:#94A3B8;margin-top:4px;">فاتورة إلكترونية — ${escapeHtml(typeLabel)}</div>
        </div>
        <div class="badge">${escapeHtml(statusLabel)}</div>
      </div>
      <div class="body">
        <div class="grid">
          <div class="cell">
            <div class="label">رقم الطلب</div>
            <div class="val"><span class="mono">${escapeHtml(invoice.orderNumber)}</span></div>
          </div>
          <div class="cell">
            <div class="label">العميل (ديسكورد)</div>
            <div class="val">${escapeHtml(invoice.userDisplayName || invoice.userUsername)}</div>
          </div>
          <div class="cell">
            <div class="label">تاريخ الإصدار</div>
            <div class="val">${escapeHtml(createdStr)}</div>
          </div>
          <div class="cell">
            <div class="label">تاريخ الدفع</div>
            <div class="val">${escapeHtml(paidStr)}</div>
          </div>
        </div>

        <table>
          <thead>
            <tr>
              <th>البند</th>
              <th>المدة</th>
              <th>المبلغ</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>باقة ${escapeHtml(planNameAr)} (${escapeHtml(typeLabel)})</td>
              <td>${invoice.durationDays} يوم</td>
              <td class="mono">${invoice.displayAmount.toFixed(2)} ${escapeHtml(currencySymbol)}</td>
            </tr>
            ${
              invoice.creditApplied > 0
                ? `<tr>
                     <td colspan="2" style="color:#34D399;">خصم رصيد الأيام المتبقية من الباقة السابقة</td>
                     <td class="mono" style="color:#34D399;">-${invoice.creditApplied.toFixed(2)} ${escapeHtml(currencySymbol)}</td>
                   </tr>`
                : ''
            }
            <tr>
              <td colspan="2" style="font-weight:700;">الإجمالي المطلوب / المدفوع</td>
              <td class="total mono">${invoice.displayAmount.toFixed(2)} ${escapeHtml(currencySymbol)}</td>
            </tr>
          </tbody>
        </table>

        ${
          invoice.status === 'paid'
            ? `<p style="font-size:12px;color:#34D399;margin-top:16px;">تم تفعيل الاشتراك بنجاح — تاريخ الانتهاء الجديد: ${escapeHtml(expiresStr)}</p>`
            : ''
        }

        <div class="actions">
          ${
            invoice.status === 'pending' && safeCheckoutUrl
              ? `<a href="${safeCheckoutUrl}" class="btn btn-primary">إتمام الدفع الآن</a>`
              : ''
          }
          <button type="button" onclick="window.print()" class="btn">طباعة / حفظ PDF</button>
          <a href="${safeAppUrl}" class="btn">العودة للموقع</a>
        </div>
      </div>
    </main>
  </body>
</html>`;
}
