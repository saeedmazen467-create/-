import type {
  BillingCycle,
  BotRuntime,
  BotStatus,
  BotTemplate,
  DiscordBotDoc,
  FileLanguage,
  PlanId,
  PlanSpec,
  SubscriptionDoc,
} from '../types/hosting';

export const ADMIN_EMAIL = 'saeedmazen467@gmail.com';

export const PLAN_CATALOG: Record<PlanId, PlanSpec> = {
  starter: {
    id: 'starter',
    nameAr: 'أساسي',
    audienceAr: 'للمشاريع الصغيرة والبوتات الشخصية',
    priceMonthlyUsd: 6,
    priceYearlyUsd: 58,
    maxBots: 2,
    maxRamMb: 1024,
    maxStorageMb: 5120,
    cpuLimitPct: 100,
    supportLevelAr: 'دعم عبر التذاكر (24 ساعة)',
    backupFrequencyAr: 'أسبوعي',
  },
  pro: {
    id: 'pro',
    nameAr: 'احترافي',
    audienceAr: 'للسيرفرات النشطة ومطوري البوتات',
    priceMonthlyUsd: 14,
    priceYearlyUsd: 134,
    maxBots: 6,
    maxRamMb: 4096,
    maxStorageMb: 20480,
    cpuLimitPct: 200,
    supportLevelAr: 'دعم ذو أولوية (4 ساعات)',
    backupFrequencyAr: 'يومي تلقائي',
  },
  enterprise: {
    id: 'enterprise',
    nameAr: 'مؤسسي',
    audienceAr: 'للشبكات الكبرى والفرق البرمجية',
    priceMonthlyUsd: 32,
    priceYearlyUsd: 307,
    maxBots: 20,
    maxRamMb: 16384,
    maxStorageMb: 102400,
    cpuLimitPct: 400,
    supportLevelAr: 'دعم مباشر مخصص',
    backupFrequencyAr: 'كل 6 ساعات',
  },
};

export const PLAN_LIST: PlanSpec[] = [
  PLAN_CATALOG.starter,
  PLAN_CATALOG.pro,
  PLAN_CATALOG.enterprise,
];

export const RUNTIME_LABELS: Record<BotRuntime, string> = {
  nodejs20: 'Node.js 20 LTS',
  python312: 'Python 3.12',
  bun1: 'Bun 1.1',
};

export const TEMPLATE_LABELS: Record<BotTemplate, string> = {
  moderation: 'بوت حماية وإدارة',
  music: 'بوت موسيقى وصوتيات',
  tickets: 'بوت تذاكر ودعم فني',
  welcome: 'بوت ترحيب ورتب',
  custom: 'مشروع فارغ مخصص',
};

export const BOT_STATUS_LABELS: Record<BotStatus, string> = {
  online: 'يعمل',
  offline: 'متوقف',
  starting: 'قيد التشغيل',
  error: 'خطأ',
};

export function getPlanLimits(planId: PlanId): Pick<PlanSpec, 'maxBots' | 'maxRamMb' | 'maxStorageMb' | 'cpuLimitPct'> {
  const plan = PLAN_CATALOG[planId] ?? PLAN_CATALOG.starter;
  return {
    maxBots: plan.maxBots,
    maxRamMb: plan.maxRamMb,
    maxStorageMb: plan.maxStorageMb,
    cpuLimitPct: plan.cpuLimitPct,
  };
}

export function getTimestampMillis(
  value: { toMillis: () => number; seconds?: number } | Date | number | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value instanceof Date) return value.getTime();
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (typeof value.seconds === 'number') return value.seconds * 1000;
  return null;
}

export function isSubscriptionActive(
  sub: SubscriptionDoc | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!sub) return false;
  if (sub.status !== 'active') return false;
  const expiresMs = getTimestampMillis(sub.expiresAt);
  if (expiresMs === null) return false;
  return expiresMs > nowMs;
}

export function getRemainingDays(
  sub: SubscriptionDoc | null | undefined,
  nowMs: number = Date.now(),
): number {
  if (!sub) return 0;
  const expiresMs = getTimestampMillis(sub.expiresAt);
  if (expiresMs === null || expiresMs <= nowMs) return 0;
  return Math.ceil((expiresMs - nowMs) / (1000 * 60 * 60 * 24));
}

export function getDurationDaysForCycle(cycle: BillingCycle): number {
  if (cycle === 'yearly') return 365;
  if (cycle === 'quarterly') return 90;
  return 30;
}

export function getPlanTierRank(planId: PlanId): number {
  if (planId === 'enterprise') return 3;
  if (planId === 'pro') return 2;
  return 1;
}

export function getCyclePrice(plan: PlanSpec, cycle: BillingCycle): number {
  const monthly = Math.max(0, Number(plan.priceMonthlyUsd) || 0);
  if (cycle === 'yearly') {
    const yearly = Number(plan.priceYearlyUsd);
    return Number.isFinite(yearly) && yearly > 0 ? yearly : Math.round(monthly * 10 * 100) / 100;
  }
  if (cycle === 'quarterly') {
    return Math.round(monthly * 3 * 100) / 100;
  }
  return Math.round(monthly * 100) / 100;
}

/**
 * Calculates the prorated price difference when upgrading from an active lower-tier
 * subscription to a higher-tier plan. The user only pays for the difference on their
 * remaining days (minimum $1 so payment gateways always accept the charge).
 */
export function calculateUpgradeDiff(
  sub: SubscriptionDoc | null | undefined,
  currentPlan: PlanSpec,
  targetPlan: PlanSpec,
  nowMs: number = Date.now(),
): { remainingDays: number; fullPrice: number; creditApplied: number; payAmount: number } {
  const remainingDays = getRemainingDays(sub, nowMs);
  const fullPrice = Math.max(0, Number(targetPlan.priceMonthlyUsd) || 0);
  if (remainingDays <= 0 || !isSubscriptionActive(sub, nowMs)) {
    return {
      remainingDays: 0,
      fullPrice,
      creditApplied: 0,
      payAmount: fullPrice,
    };
  }
  const currentDaily = (Number(currentPlan.priceMonthlyUsd) || 0) / 30;
  const targetDaily = fullPrice / 30;
  const cappedDays = Math.min(remainingDays, 365);
  const creditApplied = Math.round(currentDaily * cappedDays * 100) / 100;
  const rawDiff = Math.round((targetDaily - currentDaily) * cappedDays * 100) / 100;
  const payAmount = Math.max(1, Math.min(fullPrice * Math.max(1, Math.ceil(cappedDays / 30)), rawDiff));
  return {
    remainingDays,
    fullPrice,
    creditApplied: Math.round(Math.min(creditApplied, fullPrice) * 100) / 100,
    payAmount: Math.round(payAmount * 100) / 100,
  };
}

export function getPlanMonthlySar(plan: PlanSpec, sarRate = 3.75): number {
  if (typeof plan.priceMonthlySar === 'number' && Number.isFinite(plan.priceMonthlySar) && plan.priceMonthlySar >= 0) {
    return Math.round(plan.priceMonthlySar * 100) / 100;
  }
  const usd = Math.max(0, Number(plan.priceMonthlyUsd) || 0);
  const rate = Number.isFinite(sarRate) && sarRate > 0 ? sarRate : 3.75;
  return Math.round(usd * rate * 100) / 100;
}

export function getPlanYearlySar(plan: PlanSpec, sarRate = 3.75): number {
  if (typeof plan.priceYearlySar === 'number' && Number.isFinite(plan.priceYearlySar) && plan.priceYearlySar >= 0) {
    return Math.round(plan.priceYearlySar * 100) / 100;
  }
  const usd = Math.max(0, Number(plan.priceYearlyUsd) || 0);
  const rate = Number.isFinite(sarRate) && sarRate > 0 ? sarRate : 3.75;
  return Math.round(usd * rate * 100) / 100;
}

export function getCyclePriceSar(plan: PlanSpec, cycle: BillingCycle, sarRate = 3.75): number {
  const monthly = getPlanMonthlySar(plan, sarRate);
  if (cycle === 'yearly') {
    const yearly = getPlanYearlySar(plan, sarRate);
    return yearly > 0 ? yearly : Math.round(monthly * 10 * 100) / 100;
  }
  if (cycle === 'quarterly') {
    return Math.round(monthly * 3 * 100) / 100;
  }
  return monthly;
}

export function calculateUpgradeDiffSar(
  sub: SubscriptionDoc | null | undefined,
  currentPlan: PlanSpec,
  targetPlan: PlanSpec,
  sarRate = 3.75,
  nowMs: number = Date.now(),
): { remainingDays: number; fullPrice: number; creditApplied: number; payAmount: number } {
  const remainingDays = getRemainingDays(sub, nowMs);
  const fullPrice = getPlanMonthlySar(targetPlan, sarRate);
  if (remainingDays <= 0 || !isSubscriptionActive(sub, nowMs)) {
    return { remainingDays: 0, fullPrice, creditApplied: 0, payAmount: fullPrice };
  }
  const currentDaily = getPlanMonthlySar(currentPlan, sarRate) / 30;
  const targetDaily = fullPrice / 30;
  const cappedDays = Math.min(remainingDays, 365);
  const creditApplied = Math.round(currentDaily * cappedDays * 100) / 100;
  const rawDiff = Math.round((targetDaily - currentDaily) * cappedDays * 100) / 100;
  const payAmount = Math.max(1, Math.min(fullPrice * Math.max(1, Math.ceil(cappedDays / 30)), rawDiff));
  return {
    remainingDays,
    fullPrice,
    creditApplied: Math.round(Math.min(creditApplied, fullPrice) * 100) / 100,
    payAmount: Math.round(payAmount * 100) / 100,
  };
}

export function generateOrderNumber(nowMs: number = Date.now()): string {
  const d = new Date(nowMs);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let suffix = '';
  for (let i = 0; i < 4; i += 1) {
    suffix += chars[Math.floor(Math.random() * chars.length)];
  }
  return `Q1-${yyyy}${mm}${dd}-${suffix}`;
}

export function formatRamMb(mb: number): string {
  if (!Number.isFinite(mb) || mb <= 0) return '0 MB';
  if (mb >= 1024) {
    const gb = mb / 1024;
    return `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`;
  }
  return `${Math.round(mb)} MB`;
}

export function formatUptime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0د';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}ي ${hours}س`;
  if (hours > 0) return `${hours}س ${minutes}د`;
  return `${minutes}د`;
}

export interface BotQuotaCheck {
  allowed: boolean;
  reason?: string;
}

export function canCreateBot(
  sub: SubscriptionDoc | null | undefined,
  isAdmin: boolean,
  currentBotCount: number,
  requestedRamMb: number,
  usedRamMb: number,
  nowMs: number = Date.now(),
): BotQuotaCheck {
  if (!isAdmin && !isSubscriptionActive(sub, nowMs)) {
    return { allowed: false, reason: 'يتطلب إنشاء البوت اشتراكاً نشطاً وغير منتهي.' };
  }
  if (!isAdmin && sub) {
    if (currentBotCount >= sub.maxBots) {
      return {
        allowed: false,
        reason: `وصلت للحد الأقصى من البوتات في باقتك (${sub.maxBots} بوت). قم بترقية الباقة لإضافة المزيد.`,
      };
    }
    if (usedRamMb + requestedRamMb > sub.maxRamMb) {
      return {
        allowed: false,
        reason: `الذاكرة المطلوبة (${formatRamMb(requestedRamMb)}) تتجاوز المساحة المتبقية (${formatRamMb(Math.max(0, sub.maxRamMb - usedRamMb))}).`,
      };
    }
  }
  if (requestedRamMb < 128 || requestedRamMb > 16384) {
    return { allowed: false, reason: 'قيمة الذاكرة يجب أن تكون بين 128 MB و 16 GB.' };
  }
  return { allowed: true };
}

export function normalizeActivationCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, '');
}

export function isValidActivationCodeFormat(raw: string): boolean {
  const code = normalizeActivationCode(raw);
  return code.length >= 6 && code.length <= 40 && /^[A-Z0-9-]+$/.test(code);
}

export function generateActivationCode(planId: PlanId, randomFn: () => number = Math.random): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const seg = (len: number) =>
    Array.from({ length: len }, () => chars[Math.floor(randomFn() * chars.length) % chars.length]).join('');
  const tag = planId === 'enterprise' ? 'ENT' : planId === 'pro' ? 'PRO' : 'STR';
  return `MADAR-${tag}-${seg(4)}-${seg(4)}`;
}

export function validateBotName(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed.length < 2) return 'اسم البوت يجب أن لا يقل عن حرفين.';
  if (trimmed.length > 60) return 'اسم البوت يجب أن لا يتجاوز 60 حرفاً.';
  return null;
}

export function validateEnvKey(key: string): string | null {
  const trimmed = key.trim();
  if (!trimmed) return 'مفتاح المتغير مطلوب.';
  if (trimmed.length > 64) return 'مفتاح المتغير يجب أن لا يتجاوز 64 حرفاً.';
  if (!/^[A-Z][A-Z0-9_]*$/.test(trimmed)) {
    return 'يجب أن يبدأ المفتاح بحرف إنجليزي كبير ويحتوي فقط على حروف كبيرة وأرقام وشرطة سفلية (_).';
  }
  return null;
}

export function validateFilePath(path: string): string | null {
  const trimmed = path.trim();
  if (!trimmed) return 'مسار الملف مطلوب.';
  if (trimmed.length > 120) return 'مسار الملف طويل جداً (الحد الأقصى 120 حرفاً).';
  if (trimmed.startsWith('/') || trimmed.includes('..') || trimmed.includes('\\')) {
    return 'مسار الملف غير آمن. استخدم مساراً نسبياً مثل src/index.js.';
  }
  return null;
}

export function detectLanguageFromPath(path: string): FileLanguage {
  const lower = path.toLowerCase();
  if (lower.endsWith('.ts') || lower.endsWith('.tsx')) return 'typescript';
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return 'javascript';
  if (lower.endsWith('.py')) return 'python';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.env') || lower === 'env') return 'env';
  return 'text';
}

export function buildDiscordInviteUrl(clientId: string, permissions: string = '8'): string | null {
  const cleaned = clientId.trim();
  if (!/^\d{15,22}$/.test(cleaned)) return null;
  return `https://discord.com/api/oauth2/authorize?client_id=${cleaned}&permissions=${permissions}&scope=bot%20applications.commands`;
}

export function filterBots(
  bots: DiscordBotDoc[],
  searchQuery: string,
  statusFilter: 'all' | BotStatus,
): DiscordBotDoc[] {
  const q = searchQuery.trim().toLowerCase();
  return bots.filter((bot) => {
    if (statusFilter !== 'all' && bot.status !== statusFilter) return false;
    if (!q) return true;
    return (
      bot.name.toLowerCase().includes(q) ||
      bot.description.toLowerCase().includes(q) ||
      bot.runtime.toLowerCase().includes(q) ||
      bot.template.toLowerCase().includes(q) ||
      bot.clientId.toLowerCase().includes(q)
    );
  });
}

export function sanitizeIdSegment(input: string): string {
  const cleaned = input.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  return cleaned || `item_${Date.now()}`;
}

export function getDefaultStartCommand(runtime: BotRuntime): string {
  if (runtime === 'python312') return 'python3 main.py';
  if (runtime === 'bun1') return 'bun run index.ts';
  return 'node bot.js';
}

export interface StarterFileSeed {
  id: string;
  path: string;
  language: FileLanguage;
  content: string;
}

export function getStarterFiles(runtime: BotRuntime, template: BotTemplate, botName: string): StarterFileSeed[] {
  if (runtime === 'python312') {
    return [
      {
        id: 'main_py',
        path: 'main.py',
        language: 'python',
        content: `import os\nimport discord\nfrom discord.ext import commands\n\nTOKEN = os.getenv("DISCORD_TOKEN", "")\nintents = discord.Intents.default()\nintents.message_content = True\n\nbot = commands.Bot(command_prefix=os.getenv("PREFIX", "!"), intents=intents)\n\n@bot.event\nasync def on_ready():\n    print(f"[READY] {bot.user} متصل بنجاح ({len(bot.guilds)} سيرفر)")\n\n@bot.command()\nasync def ping(ctx):\n    await ctx.send(f"Pong! {round(bot.latency * 1000)}ms")\n\nif __name__ == "__main__":\n    if not TOKEN:\n        print("[تنبيه] أضف DISCORD_TOKEN في ملف .env ثم ثبّت حزمة discord.py")\n    else:\n        bot.run(TOKEN)\n`,
      },
      {
        id: 'requirements_txt',
        path: 'requirements.txt',
        language: 'text',
        content: `discord.py>=2.4.0\npython-dotenv>=1.0.1\n`,
      },
      {
        id: 'database_json',
        path: 'database.json',
        language: 'json',
        content: JSON.stringify({ botName, template, records: {} }, null, 2),
      },
      {
        id: 'rules_json',
        path: 'rules.json',
        language: 'json',
        content: JSON.stringify({ antiLink: true, antiSpam: true, logLevel: 'info' }, null, 2),
      },
    ];
  }

  const ext = runtime === 'bun1' ? 'ts' : 'js';
  const entryPath = runtime === 'bun1' ? 'index.ts' : 'bot.js';
  const entryContent =
    runtime === 'bun1'
      ? `import { Client, GatewayIntentBits } from 'discord.js';\n\nconst TOKEN = process.env.DISCORD_TOKEN || '';\nif (!TOKEN) {\n  console.log('[${botName}] أضف DISCORD_TOKEN في ملف .env أولاً.');\n  process.exit(0);\n}\n\nconst client = new Client({\n  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages],\n});\n\nclient.once('ready', () => {\n  console.log(\`[متصل] \${client.user?.tag}\`);\n});\n\nclient.login(TOKEN);\n`
      : `const fs = require('fs');\nconst rules = JSON.parse(fs.readFileSync('./rules.json', 'utf8'));\nconst TOKEN = process.env.DISCORD_TOKEN || '';\n\nif (!TOKEN) {\n  console.log('[${botName}] أضف DISCORD_TOKEN في ملف .env وثبّت discord.js من تبويب الحزم.');\n  setInterval(() => console.log('[وضع الانتظار] جاهز لتشغيل ${botName}...'), 60000);\n  return;\n}\n\nconst { Client, GatewayIntentBits, PermissionFlagsBits } = require('discord.js');\nconst client = new Client({\n  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],\n});\n\nclient.once('ready', () => console.log(\`[متصل] \${client.user.tag}\`));\n\nclient.on('messageCreate', async (msg) => {\n  if (msg.author.bot || !msg.guild) return;\n  if (msg.content === (process.env.PREFIX || '!') + 'ping') {\n    return msg.reply(\`Pong! \${client.ws.ping}ms\`);\n  }\n  if (rules.antiLink && !msg.member?.permissions.has(PermissionFlagsBits.Administrator)) {\n    if (/(discord\\.gg\\/|https?:\\/\\/)/i.test(msg.content)) {\n      await msg.delete().catch(() => {});\n    }\n  }\n});\n\nclient.login(TOKEN);\n`;

  return [
    {
      id: runtime === 'bun1' ? 'index_ts' : 'bot_js',
      path: entryPath,
      language: runtime === 'bun1' ? 'typescript' : 'javascript',
      content: entryContent,
    },
    {
      id: 'package_json',
      path: 'package.json',
      language: 'json',
      content: JSON.stringify(
        {
          name: botName.toLowerCase().replace(/[^a-z0-9-]/g, '-') || 'madar-discord-bot',
          version: '1.0.0',
          main: entryPath,
          scripts: {
            start: getDefaultStartCommand(runtime),
          },
          dependencies: {
            'discord.js': '^14.16.3',
            dotenv: '^16.4.5',
          },
        },
        null,
        2,
      ),
    },
    {
      id: 'rules_json',
      path: 'rules.json',
      language: 'json',
      content: JSON.stringify(
        {
          antiLink: true,
          antiSpam: true,
          maxMentions: 5,
          template,
          autoRestart: true,
        },
        null,
        2,
      ),
    },
    {
      id: 'database_json',
      path: 'database.json',
      language: 'json',
      content: JSON.stringify({ warnings: {}, totalEvents: 0 }, null, 2),
    },
  ];
}

export function processConsoleCommand(
  command: string,
  bot: DiscordBotDoc,
): { level: 'info' | 'warn' | 'error' | 'system'; reply: string; nextStatus?: BotStatus; shouldClear?: boolean } {
  const cmd = command.trim().toLowerCase();
  if (!cmd) {
    return { level: 'warn', reply: 'أدخل أمراً مثل help أو status أو ping.' };
  }
  if (cmd === 'clear') {
    return { level: 'system', reply: 'تم مسح شاشة الكونسول.', shouldClear: true };
  }
  if (cmd === 'help') {
    return {
      level: 'info',
      reply: 'الأوامر المتاحة: status · ping · start · restart · stop · info · clear',
    };
  }
  if (cmd === 'status') {
    return {
      level: 'info',
      reply: `الحالة: ${BOT_STATUS_LABELS[bot.status]} | RAM: ${formatRamMb(bot.ramLimitMb)} | CPU: ${bot.cpuLimitPct}% | Ping: ${bot.pingMs}ms`,
    };
  }
  if (cmd === 'ping') {
    if (bot.status !== 'online') {
      return { level: 'warn', reply: 'البوت متوقف حالياً. استخدم start لتشغيله أولاً.' };
    }
    return { level: 'info', reply: `Discord Gateway WS Ping: ${bot.pingMs}ms` };
  }
  if (cmd === 'start') {
    return {
      level: 'system',
      reply: `جاري تشغيل البوت بالأمر: ${bot.startCommand}`,
      nextStatus: 'online',
    };
  }
  if (cmd === 'restart') {
    return {
      level: 'system',
      reply: 'جاري إعادة تشغيل الحاوية وإعادة الاتصال ببوابة ديسكورد...',
      nextStatus: 'online',
    };
  }
  if (cmd === 'stop') {
    return {
      level: 'warn',
      reply: 'تم إرسال إشارة إيقاف آمن للعملية (SIGTERM).',
      nextStatus: 'offline',
    };
  }
  if (cmd === 'info') {
    return {
      level: 'info',
      reply: `${bot.name} | Runtime: ${RUNTIME_LABELS[bot.runtime]} | Guilds: ${bot.guildCount} | Auto-Restart: ${bot.autoRestart ? 'ON' : 'OFF'}`,
    };
  }
  return {
    level: 'warn',
    reply: `أمر غير معروف: "${command.trim()}". اكتب help لعرض الأوامر المتاحة.`,
  };
}
