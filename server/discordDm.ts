import type { BillingInvoiceDoc } from '../src/types/hosting.ts';

interface DiscordEmbed {
  title: string;
  description: string;
  color: number;
  fields?: Array<{ name: string; value: string; inline?: boolean }>;
  footer?: { text: string };
  timestamp?: string;
}

export function isDiscordDmConfigured(): boolean {
  return Boolean(process.env['DISCORD_BOT_TOKEN']?.trim());
}

/**
 * Sends a real Discord DM embed via Discord REST API v10 using DISCORD_BOT_TOKEN.
 * Never throws or crashes server workflows if the token is missing or the user closed DMs.
 */
export async function sendDiscordDmEmbed(
  discordUserId: string,
  embed: DiscordEmbed,
): Promise<{ sent: boolean; reason?: string }> {
  const botToken = process.env['DISCORD_BOT_TOKEN']?.trim();
  if (!botToken) {
    return { sent: false, reason: 'DISCORD_BOT_TOKEN not configured' };
  }
  if (!/^\d{17,20}$/.test(discordUserId)) {
    return { sent: false, reason: 'invalid discord user id' };
  }

  try {
    const dmChannelRes = await fetch('https://discord.com/api/v10/users/@me/channels', {
      method: 'POST',
      headers: {
        Authorization: `Bot ${botToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ recipient_id: discordUserId }),
    });
    if (!dmChannelRes.ok) {
      return { sent: false, reason: `open dm failed (${dmChannelRes.status})` };
    }
    const channel = (await dmChannelRes.json()) as { id?: string };
    if (!channel.id) {
      return { sent: false, reason: 'missing dm channel id' };
    }

    const msgRes = await fetch(`https://discord.com/api/v10/channels/${channel.id}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bot ${botToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ embeds: [embed] }),
    });
    if (!msgRes.ok) {
      return { sent: false, reason: `send dm failed (${msgRes.status})` };
    }
    return { sent: true };
  } catch (err) {
    return {
      sent: false,
      reason: err instanceof Error ? err.message : 'dm network error',
    };
  }
}

export async function sendSubscriptionActivatedDm(params: {
  invoice: BillingInvoiceDoc;
  planNameAr: string;
  invoiceAbsoluteUrl: string;
  expiresAtMs: number;
}) {
  const { invoice, planNameAr, invoiceAbsoluteUrl, expiresAtMs } = params;
  const actionLabel =
    invoice.type === 'upgrade'
      ? 'تمت ترقية باقتك بنجاح!'
      : invoice.type === 'renew'
        ? 'تم تجديد اشتراكك بنجاح!'
        : 'تم تفعيل اشتراكك بنجاح!';
  const currencySymbol = invoice.currency === 'SAR' ? 'ر.س' : '$';
  const expiresStr = new Date(expiresAtMs).toLocaleDateString('ar-SA');

  return sendDiscordDmEmbed(invoice.userId, {
    title: `✅ ${actionLabel} — Q1 Host`,
    description: `شكراً لك! تم تأكيد الدفع وتفعيل اشتراكك فوراً. يمكنك إدارة بوتاتك من لوحة التحكم الآن.`,
    color: 0x16a34a,
    fields: [
      { name: 'رقم الطلب', value: `\`${invoice.orderNumber}\``, inline: true },
      { name: 'الباقة', value: planNameAr, inline: true },
      { name: 'المبلغ المدفوع', value: `${invoice.displayAmount.toFixed(2)} ${currencySymbol}`, inline: true },
      { name: 'تاريخ الانتهاء الجديد', value: expiresStr, inline: true },
      { name: 'رابط الفاتورة', value: `[اضغط هنا لعرض الفاتورة](${invoiceAbsoluteUrl})`, inline: false },
    ],
    footer: { text: 'Q1 Host Billing' },
    timestamp: new Date().toISOString(),
  });
}

export async function sendExpiryReminderDm(params: {
  discordUserId: string;
  planNameAr: string;
  remainingDays: number;
  invoice: BillingInvoiceDoc;
  paymentOrInvoiceUrl: string;
  expiresAtMs: number;
}) {
  const { discordUserId, planNameAr, remainingDays, invoice, paymentOrInvoiceUrl, expiresAtMs } = params;
  const currencySymbol = invoice.currency === 'SAR' ? 'ر.س' : '$';
  const expiresStr = new Date(expiresAtMs).toLocaleDateString('ar-SA');

  return sendDiscordDmEmbed(discordUserId, {
    title: `⏳ تنبيه: اشتراكك ينتهي خلال ${remainingDays} ${remainingDays === 1 ? 'يوم' : 'أيام'}`,
    description: `اشتراكك في باقة **${planNameAr}** على **Q1 Host** قارب على الانتهاء. لتفادي إيقاف بوتاتك تلقائياً، يرجى السداد قبل تاريخ الانتهاء.`,
    color: 0xf59e0b,
    fields: [
      { name: 'رقم الفاتورة', value: `\`${invoice.orderNumber}\``, inline: true },
      { name: 'المبلغ المطلوب للتجديد', value: `${invoice.displayAmount.toFixed(2)} ${currencySymbol}`, inline: true },
      { name: 'تاريخ الانتهاء', value: expiresStr, inline: true },
      { name: 'رابط السداد والفاتورة', value: `[اضغط هنا للسداد وتجديد الاشتراك](${paymentOrInvoiceUrl})`, inline: false },
    ],
    footer: { text: 'Q1 Host Auto-Renewal Reminder' },
    timestamp: new Date().toISOString(),
  });
}

export async function sendSubscriptionExpiredDm(params: {
  discordUserId: string;
  planNameAr: string;
  invoice: BillingInvoiceDoc;
  paymentOrInvoiceUrl: string;
}) {
  const { discordUserId, planNameAr, invoice, paymentOrInvoiceUrl } = params;
  const currencySymbol = invoice.currency === 'SAR' ? 'ر.س' : '$';

  return sendDiscordDmEmbed(discordUserId, {
    title: '⛔ انتهى اشتراكك وتم إيقاف البوتات',
    description: `انتهت مدة اشتراكك في باقة **${planNameAr}** ولم يتم السداد، لذلك تم إيقاف تشغيل جميع بوتاتك تلقائياً حتى يتم التجديد.`,
    color: 0xef4444,
    fields: [
      { name: 'رقم فاتورة التجديد', value: `\`${invoice.orderNumber}\``, inline: true },
      { name: 'مبلغ التجديد', value: `${invoice.displayAmount.toFixed(2)} ${currencySymbol}`, inline: true },
      { name: 'رابط السداد وإعادة التشغيل', value: `[اضغط هنا للسداد وتفعيل البوتات](${paymentOrInvoiceUrl})`, inline: false },
    ],
    footer: { text: 'Q1 Host Billing' },
    timestamp: new Date().toISOString(),
  });
}

export async function sendManualPaymentRequestDm(params: {
  discordUserId: string;
  planNameAr: string;
  remainingDays: number;
  invoice: BillingInvoiceDoc;
  paymentOrInvoiceUrl: string;
  invoiceAbsoluteUrl: string;
}) {
  const { discordUserId, planNameAr, remainingDays, invoice, paymentOrInvoiceUrl, invoiceAbsoluteUrl } = params;
  const currencySymbol = invoice.currency === 'SAR' ? 'ر.س' : '$';
  const daysText =
    remainingDays <= 0
      ? 'منتهي حالياً'
      : `متبقي ${remainingDays} ${remainingDays === 1 ? 'يوم' : 'أيام'}`;

  return sendDiscordDmEmbed(discordUserId, {
    title: '💳 طلب سداد اشتراك — Q1 Host',
    description: `أهلاً بك! تطلب منك إدارة **Q1 Host** سداد مبلغ تجديد باقة **${planNameAr}** عبر رابط الدفع المباشر بالأسفل لتفعيل/تمديد اشتراكك فوراً.`,
    color: 0x2563eb,
    fields: [
      { name: 'رقم الطلب', value: `\`${invoice.orderNumber}\``, inline: true },
      { name: 'المبلغ المطلوب', value: `${invoice.displayAmount.toFixed(2)} ${currencySymbol}`, inline: true },
      { name: 'حالة الاشتراك', value: daysText, inline: true },
      { name: 'رابط الدفع المباشر', value: `[اضغط هنا للدفع الآن](${paymentOrInvoiceUrl})`, inline: false },
      { name: 'رابط الفاتورة', value: `[عرض الفاتورة](${invoiceAbsoluteUrl})`, inline: false },
    ],
    footer: { text: 'Q1 Host Store Billing' },
    timestamp: new Date().toISOString(),
  });
}

