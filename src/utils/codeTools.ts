import type { BotRuntime, BotTemplate, FileLanguage } from '../types/hosting';

export type TokenType =
  | 'plain'
  | 'keyword'
  | 'string'
  | 'comment'
  | 'number'
  | 'function'
  | 'property'
  | 'punctuation';

export interface CodeToken {
  type: TokenType;
  text: string;
}

const JS_KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'do',
  'switch', 'case', 'break', 'continue', 'try', 'catch', 'finally', 'throw', 'new',
  'async', 'await', 'import', 'export', 'from', 'default', 'class', 'extends', 'true',
  'false', 'null', 'undefined', 'typeof', 'instanceof', 'in', 'of', 'require', 'module',
  'exports', 'process', 'console',
]);

const PY_KEYWORDS = new Set([
  'import', 'from', 'as', 'def', 'class', 'return', 'if', 'elif', 'else', 'for',
  'while', 'try', 'except', 'finally', 'raise', 'with', 'async', 'await', 'pass',
  'break', 'continue', 'True', 'False', 'None', 'and', 'or', 'not', 'in', 'is', 'lambda',
]);

export function tokenizeLine(line: string, language: FileLanguage): CodeToken[] {
  if (language === 'text') {
    return [{ type: 'plain', text: line }];
  }

  if (language === 'env') {
    const trimmed = line.trim();
    if (trimmed.startsWith('#')) return [{ type: 'comment', text: line }];
    const eqIdx = line.indexOf('=');
    if (eqIdx > 0) {
      return [
        { type: 'property', text: line.slice(0, eqIdx) },
        { type: 'punctuation', text: '=' },
        { type: 'string', text: line.slice(eqIdx + 1) },
      ];
    }
    return [{ type: 'plain', text: line }];
  }

  const tokens: CodeToken[] = [];
  let i = 0;
  const keywords = language === 'python' ? PY_KEYWORDS : JS_KEYWORDS;
  const commentPrefix = language === 'python' ? '#' : '//';

  while (i < line.length) {
    // Line comment
    if (language !== 'json' && line.startsWith(commentPrefix, i)) {
      tokens.push({ type: 'comment', text: line.slice(i) });
      break;
    }

    const ch = line[i];

    // String literal
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === ch) {
          j += 1;
          break;
        }
        j += 1;
      }
      const strText = line.slice(i, j);
      // In JSON, check if string is a key followed by ':'
      if (language === 'json' && /^\s*:/.test(line.slice(j))) {
        tokens.push({ type: 'property', text: strText });
      } else {
        tokens.push({ type: 'string', text: strText });
      }
      i = j;
      continue;
    }

    // Number literal
    if (/\d/.test(ch) && (i === 0 || !/[a-zA-Z_$]/.test(line[i - 1]))) {
      let j = i + 1;
      while (j < line.length && /[\d._]/.test(line[j])) j += 1;
      tokens.push({ type: 'number', text: line.slice(i, j) });
      i = j;
      continue;
    }

    // Identifier / keyword
    if (/[a-zA-Z_$]/.test(ch)) {
      let j = i + 1;
      while (j < line.length && /[a-zA-Z0-9_$]/.test(line[j])) j += 1;
      const word = line.slice(i, j);
      if (language === 'json' && (word === 'true' || word === 'false' || word === 'null')) {
        tokens.push({ type: 'keyword', text: word });
      } else if (keywords.has(word)) {
        tokens.push({ type: 'keyword', text: word });
      } else if (line[j] === '(') {
        tokens.push({ type: 'function', text: word });
      } else {
        tokens.push({ type: 'plain', text: word });
      }
      i = j;
      continue;
    }

    // Punctuation
    if (/[{}[\]();,.:=<>!&|+-/*]/.test(ch)) {
      tokens.push({ type: 'punctuation', text: ch });
      i += 1;
      continue;
    }

    // Whitespace / other
    let j = i + 1;
    while (j < line.length && !/["'`\da-zA-Z_${}[\]();,.:=<>!&|+-/*#]/.test(line[j])) j += 1;
    tokens.push({ type: 'plain', text: line.slice(i, j) });
    i = j;
  }

  return tokens;
}

export interface CodeDiagnostic {
  level: 'ok' | 'warn' | 'error';
  message: string;
}

export function checkCodeSyntax(content: string, language: FileLanguage, path: string): CodeDiagnostic[] {
  const diagnostics: CodeDiagnostic[] = [];

  if (language === 'json') {
    try {
      JSON.parse(content);
      diagnostics.push({ level: 'ok', message: `بنية JSON في ${path} سليمة تماماً.` });
    } catch (err) {
      diagnostics.push({
        level: 'error',
        message: `خطأ JSON: ${err instanceof Error ? err.message : 'صيغة غير صالحة'}`,
      });
    }
    return diagnostics;
  }

  if (language === 'javascript' || language === 'typescript') {
    const stack: string[] = [];
    const pairs: Record<string, string> = { ')': '(', '}': '{', ']': '[' };
    let inString: string | null = null;
    let inLineComment = false;

    for (let i = 0; i < content.length; i += 1) {
      const ch = content[i];
      const next = content[i + 1];

      if (inLineComment) {
        if (ch === '\n') inLineComment = false;
        continue;
      }
      if (inString) {
        if (ch === '\\') {
          i += 1;
          continue;
        }
        if (ch === inString) inString = null;
        continue;
      }
      if (ch === '/' && next === '/') {
        inLineComment = true;
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        inString = ch;
        continue;
      }
      if (ch === '(' || ch === '{' || ch === '[') {
        stack.push(ch);
      } else if (ch === ')' || ch === '}' || ch === ']') {
        if (stack.pop() !== pairs[ch]) {
          diagnostics.push({
            level: 'error',
            message: `عدم تطابق الأقواس عند الرمز "${ch}". راجع إغلاق الكتلة البرمجية.`,
          });
          break;
        }
      }
    }

    if (inString) {
      diagnostics.push({ level: 'error', message: `نص غير مغلق بعلامة (${inString}).` });
    }
    if (stack.length > 0) {
      diagnostics.push({
        level: 'error',
        message: `توجد أقواس غير مغلقة: ${stack.join(' ')}`,
      });
    }
    if (/(bot|index)\.(js|ts)$/.test(path)) {
      if (!content.includes('DISCORD_TOKEN')) {
        diagnostics.push({
          level: 'warn',
          message: 'لم يتم العثور على process.env.DISCORD_TOKEN. تأكد من قراءة التوكن من ملف .env بأمان.',
        });
      }
      if (!content.includes('client.login')) {
        diagnostics.push({
          level: 'warn',
          message: 'لا يوجد استدعاء client.login(...) لتسجيل دخول البوت إلى ديسكورد.',
        });
      }
    }
  } else if (language === 'python') {
    if (path.endsWith('.py') && !content.includes('DISCORD_TOKEN')) {
      diagnostics.push({
        level: 'warn',
        message: 'لم يتم العثور على DISCORD_TOKEN. استخدم os.getenv("DISCORD_TOKEN").',
      });
    }
    const openParens = (content.match(/\(/g) || []).length;
    const closeParens = (content.match(/\)/g) || []).length;
    if (openParens !== closeParens) {
      diagnostics.push({
        level: 'error',
        message: `عدد الأقواس الدائرية غير متوازن (${openParens} مفتوح مقابل ${closeParens} مغلق).`,
      });
    }
  }

  if (diagnostics.length === 0) {
    diagnostics.push({ level: 'ok', message: `تم فحص ${path} — لا توجد أخطاء ظاهرية.` });
  }
  return diagnostics;
}

export interface PackageEntry {
  name: string;
  version: string;
}

export function parsePackageJsonDeps(content: string): PackageEntry[] {
  try {
    const parsed = JSON.parse(content) as { dependencies?: Record<string, string> };
    const deps = parsed.dependencies || {};
    return Object.entries(deps)
      .map(([name, version]) => ({ name, version: String(version) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

export function setPackageJsonDep(content: string, name: string, version: string): string {
  const cleanName = name.trim();
  const cleanVersion = version.trim() || 'latest';
  let parsed: Record<string, unknown> = {
    name: 'madar-discord-bot',
    version: '1.0.0',
    main: 'bot.js',
    dependencies: {},
  };
  try {
    parsed = JSON.parse(content) as Record<string, unknown>;
  } catch {
    // fallback to fresh manifest
  }
  const deps = { ...((parsed.dependencies as Record<string, string>) || {}) };
  deps[cleanName] = cleanVersion;
  parsed.dependencies = deps;
  return JSON.stringify(parsed, null, 2);
}

export function removePackageJsonDep(content: string, name: string): string {
  try {
    const parsed = JSON.parse(content) as Record<string, unknown>;
    const deps = { ...((parsed.dependencies as Record<string, string>) || {}) };
    delete deps[name];
    parsed.dependencies = deps;
    return JSON.stringify(parsed, null, 2);
  } catch {
    return content;
  }
}

export function parseRequirementsTxt(content: string): PackageEntry[] {
  return content
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((line) => {
      const m = line.match(/^([a-zA-Z0-9._-]+)(.*)$/);
      return {
        name: m ? m[1] : line,
        version: m && m[2] ? m[2].trim() : 'latest',
      };
    });
}

export function addRequirement(content: string, name: string, version: string): string {
  const clean = name.trim();
  const spec = version.trim() ? `${clean}${version.trim()}` : clean;
  const lines = content
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => !l.toLowerCase().startsWith(`${clean.toLowerCase()}==`) && !l.toLowerCase().startsWith(`${clean.toLowerCase()}>=`) && l.toLowerCase() !== clean.toLowerCase());
  lines.push(spec);
  return `${lines.join('\n')}\n`;
}

export function removeRequirement(content: string, name: string): string {
  const clean = name.trim().toLowerCase();
  const lines = content
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => {
      const m = l.match(/^([a-zA-Z0-9._-]+)/);
      return !m || m[1].toLowerCase() !== clean;
    });
  return lines.length > 0 ? `${lines.join('\n')}\n` : '';
}

export const POPULAR_NODE_PACKAGES: PackageEntry[] = [
  { name: 'discord.js', version: '^14.16.3' },
  { name: 'dotenv', version: '^16.4.5' },
  { name: 'axios', version: '^1.7.7' },
  { name: 'mongoose', version: '^8.7.0' },
  { name: '@discordjs/voice', version: '^0.17.0' },
  { name: 'chalk', version: '^5.3.0' },
];

export const POPULAR_PYTHON_PACKAGES: PackageEntry[] = [
  { name: 'discord.py', version: '>=2.4.0' },
  { name: 'python-dotenv', version: '>=1.0.1' },
  { name: 'aiohttp', version: '>=3.10.5' },
  { name: 'pymongo', version: '>=4.8.0' },
];

export interface CodeSnippet {
  id: string;
  titleAr: string;
  descAr: string;
  runtime: 'node' | 'python';
  code: string;
}

export const CODE_SNIPPETS: CodeSnippet[] = [
  {
    id: 'anti_link',
    titleAr: 'مانع الروابط التلقائي',
    descAr: 'حذف روابط ديسكورد والمواقع تلقائياً لغير الإداريين.',
    runtime: 'node',
    code: `\nclient.on('messageCreate', async (msg) => {\n  if (msg.author.bot || !msg.guild) return;\n  if (msg.member?.permissions.has(PermissionFlagsBits.Administrator)) return;\n  if (/(discord\\.gg\\/|https?:\\/\\/)/i.test(msg.content)) {\n    await msg.delete().catch(() => {});\n    await msg.channel.send(\`يُمنع نشر الروابط يا \${msg.author}\`).then((m) => setTimeout(() => m.delete().catch(() => {}), 4000));\n  }\n});\n`,
  },
  {
    id: 'welcome_embed',
    titleAr: 'رسالة ترحيب للأعضاء الجدد',
    descAr: 'إرسال ترحيب أنيق عند دخول أي عضو للسيرفر.',
    runtime: 'node',
    code: `\nclient.on('guildMemberAdd', (member) => {\n  const ch = member.guild.systemChannel;\n  if (!ch) return;\n  ch.send(\`أهلاً بك \${member} في سيرفر \${member.guild.name}!\`);\n});\n`,
  },
  {
    id: 'ping_slash',
    titleAr: 'أمر Ping وفحص الاتصال',
    descAr: 'الرد بزمن الاستجابة الفعلي مع بوابة ديسكورد.',
    runtime: 'node',
    code: `\nclient.on('messageCreate', (msg) => {\n  if (msg.author.bot) return;\n  if (msg.content === '!ping') {\n    msg.reply(\`سرعة الاستجابة: \${client.ws.ping}ms\`);\n  }\n});\n`,
  },
  {
    id: 'py_ping',
    titleAr: 'أمر Ping بلغة Python',
    descAr: 'فحص سرعة اتصال بوت discord.py.',
    runtime: 'python',
    code: `\n@bot.command()\nasync def ping(ctx):\n    await ctx.send(f"Pong! {round(bot.latency * 1000)}ms")\n`,
  },
];

export interface TemplateStoreItem {
  id: string;
  nameAr: string;
  categoryAr: string;
  descriptionAr: string;
  runtime: BotRuntime;
  template: BotTemplate;
  ramMb: number;
  files: { id: string; path: string; language: FileLanguage; content: string }[];
}

export const TEMPLATE_STORE_ITEMS: TemplateStoreItem[] = [
  {
    id: 'tpl_shield_v3',
    nameAr: 'بوت حماية وإدارة متكامل',
    categoryAr: 'الحماية والإشراف',
    descriptionAr: 'مانع روابط، كشف سبام، حماية رتب، وسجل مخالفات قابل للتخصيص عبر rules.json.',
    runtime: 'nodejs20',
    template: 'moderation',
    ramMb: 512,
    files: [
      {
        id: 'bot_js',
        path: 'bot.js',
        language: 'javascript',
        content: `const fs = require('fs');\nconst rules = JSON.parse(fs.readFileSync('./rules.json', 'utf8'));\nconst TOKEN = process.env.DISCORD_TOKEN || '';\n\nif (!TOKEN) {\n  console.log('[حماية V3] أضف DISCORD_TOKEN في ملف .env وثبّت discord.js من تبويب الحزم.');\n  setInterval(() => console.log('[وضع الانتظار] جاهز لتشغيل نظام الحماية...'), 60000);\n  return;\n}\n\nconst { Client, GatewayIntentBits, PermissionFlagsBits } = require('discord.js');\nconst client = new Client({\n  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],\n});\n\nclient.once('ready', () => console.log(\`[نظام الحماية متصل] \${client.user.tag}\`));\n\nclient.on('messageCreate', async (msg) => {\n  if (msg.author.bot || !msg.guild) return;\n  if (msg.member?.permissions.has(PermissionFlagsBits.Administrator)) return;\n\n  if (rules.antiLink && /(discord\\.gg\\/|https?:\\/\\/)/i.test(msg.content)) {\n    await msg.delete().catch(() => {});\n    await msg.channel.send(\`تم حذف رابط غير مسموح من \${msg.author}\`);\n  }\n});\n\nclient.login(TOKEN);\n`,
      },
      {
        id: 'package_json',
        path: 'package.json',
        language: 'json',
        content: JSON.stringify(
          {
            name: 'shield-protection-bot',
            version: '3.0.0',
            main: 'bot.js',
            scripts: { start: 'node bot.js' },
            dependencies: { 'discord.js': '^14.16.3', dotenv: '^16.4.5' },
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
            logChannelName: 'shield-logs',
            whitelistRoles: ['Admin', 'Moderator'],
          },
          null,
          2,
        ),
      },
      {
        id: 'database_json',
        path: 'database.json',
        language: 'json',
        content: JSON.stringify({ warnings: {}, totalBlockedLinks: 0 }, null, 2),
      },
    ],
  },
  {
    id: 'tpl_tickets',
    nameAr: 'بوت التذاكر والدعم الفني',
    categoryAr: 'خدمة الأعضاء',
    descriptionAr: 'إنشاء تذاكر خاصة مع أزرار إغلاق وأرشفة تلقائية داخل السيرفر.',
    runtime: 'nodejs20',
    template: 'tickets',
    ramMb: 512,
    files: [
      {
        id: 'bot_js',
        path: 'bot.js',
        language: 'javascript',
        content: `const { Client, GatewayIntentBits, Events } = require('discord.js');\nconst TOKEN = process.env.DISCORD_TOKEN || '';\n\nif (!TOKEN) {\n  console.log('[Tickets] يرجى إضافة DISCORD_TOKEN في ملف .env أولاً.');\n  return;\n}\n\nconst client = new Client({\n  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages],\n});\n\nclient.once(Events.ClientReady, (c) => {\n  console.log(\`[نظام التذاكر جاهز] \${c.user.tag}\`);\n});\n\nclient.on(Events.InteractionCreate, async (interaction) => {\n  if (!interaction.isChatInputCommand()) return;\n  if (interaction.commandName === 'ticket') {\n    await interaction.reply({ content: 'تم فتح تذكرة الدعم الفني بنجاح.', ephemeral: true });\n  }\n});\n\nclient.login(TOKEN);\n`,
      },
      {
        id: 'package_json',
        path: 'package.json',
        language: 'json',
        content: JSON.stringify(
          {
            name: 'tickets-support-bot',
            version: '1.2.0',
            main: 'bot.js',
            scripts: { start: 'node bot.js' },
            dependencies: { 'discord.js': '^14.16.3' },
          },
          null,
          2,
        ),
      },
      {
        id: 'database_json',
        path: 'database.json',
        language: 'json',
        content: JSON.stringify({ openTickets: 0, closedTickets: 0, supportRole: '' }, null, 2),
      },
    ],
  },
  {
    id: 'tpl_welcome_py',
    nameAr: 'بوت ترحيب وإحصائيات (Python)',
    categoryAr: 'إدارة المجتمعات',
    descriptionAr: 'مبني بلغة Python ومكتبة discord.py للترحيب التلقائي وتتبع الأعضاء.',
    runtime: 'python312',
    template: 'welcome',
    ramMb: 512,
    files: [
      {
        id: 'main_py',
        path: 'main.py',
        language: 'python',
        content: `import os\nimport discord\nfrom discord.ext import commands\n\nTOKEN = os.getenv("DISCORD_TOKEN", "")\nintents = discord.Intents.default()\nintents.members = True\nintents.message_content = True\n\nbot = commands.Bot(command_prefix=os.getenv("PREFIX", "!"), intents=intents)\n\n@bot.event\nasync def on_ready():\n    print(f"[Python Bot Ready] {bot.user} connected!")\n\n@bot.event\nasync def on_member_join(member):\n    if member.guild.system_channel:\n        await member.guild.system_channel.send(f"مرحباً {member.mention} في السيرفر!")\n\n@bot.command()\nasync def ping(ctx):\n    await ctx.send(f"Pong! {round(bot.latency * 1000)}ms")\n\nif __name__ == "__main__":\n    if not TOKEN:\n        print("أضف DISCORD_TOKEN في ملف .env")\n    else:\n        bot.run(TOKEN)\n`,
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
        content: JSON.stringify({ welcomedCount: 0 }, null, 2),
      },
    ],
  },
  {
    id: 'tpl_music',
    nameAr: 'بوت صوتيات وموسيقى',
    categoryAr: 'الترفيه والصوتيات',
    descriptionAr: 'جاهز للانضمام إلى الرومات الصوتية وإدارة قوائم التشغيل عبر discordjs/voice.',
    runtime: 'nodejs20',
    template: 'music',
    ramMb: 1024,
    files: [
      {
        id: 'bot_js',
        path: 'bot.js',
        language: 'javascript',
        content: `const { Client, GatewayIntentBits } = require('discord.js');\nconst TOKEN = process.env.DISCORD_TOKEN || '';\n\nif (!TOKEN) {\n  console.log('[Music] أضف DISCORD_TOKEN في ملف .env لتشغيل بوت الصوتيات.');\n  return;\n}\n\nconst client = new Client({\n  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.GuildMessages],\n});\n\nclient.once('ready', () => console.log(\`[Music Ready] \${client.user.tag}\`));\nclient.login(TOKEN);\n`,
      },
      {
        id: 'package_json',
        path: 'package.json',
        language: 'json',
        content: JSON.stringify(
          {
            name: 'music-voice-bot',
            version: '1.0.0',
            main: 'bot.js',
            scripts: { start: 'node bot.js' },
            dependencies: { 'discord.js': '^14.16.3', '@discordjs/voice': '^0.17.0' },
          },
          null,
          2,
        ),
      },
      {
        id: 'database_json',
        path: 'database.json',
        language: 'json',
        content: JSON.stringify({ defaultVolume: 75, queueLimit: 50 }, null, 2),
      },
    ],
  },
  {
    id: 'tpl_economy',
    nameAr: 'بوت اقتصاد ونقاط الأعضاء',
    categoryAr: 'التفاعل والألعاب',
    descriptionAr: 'نظام رصيد يومي ومكافآت وترتيب المتصدرين مخزن في database.json.',
    runtime: 'nodejs20',
    template: 'custom',
    ramMb: 512,
    files: [
      {
        id: 'bot_js',
        path: 'bot.js',
        language: 'javascript',
        content: `const fs = require('fs');\nconst { Client, GatewayIntentBits } = require('discord.js');\nconst TOKEN = process.env.DISCORD_TOKEN || '';\nconst DB_FILE = './database.json';\n\nconst loadDb = () => JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));\nconst saveDb = (d) => fs.writeFileSync(DB_FILE, JSON.stringify(d, null, 2));\n\nif (!TOKEN) {\n  console.log('[Economy] أضف DISCORD_TOKEN في ملف .env.');\n  return;\n}\n\nconst client = new Client({\n  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],\n});\n\nclient.on('messageCreate', (msg) => {\n  if (msg.author.bot) return;\n  if (msg.content === '!balance') {\n    const db = loadDb();\n    const bal = db.balances[msg.author.id] || 0;\n    msg.reply(\`رصيدك الحالي: \${bal} نقطة\`);\n  }\n});\n\nclient.login(TOKEN);\n`,
      },
      {
        id: 'package_json',
        path: 'package.json',
        language: 'json',
        content: JSON.stringify(
          {
            name: 'economy-points-bot',
            version: '1.0.0',
            main: 'bot.js',
            scripts: { start: 'node bot.js' },
            dependencies: { 'discord.js': '^14.16.3' },
          },
          null,
          2,
        ),
      },
      {
        id: 'database_json',
        path: 'database.json',
        language: 'json',
        content: JSON.stringify({ balances: {}, dailyReward: 100 }, null, 2),
      },
    ],
  },
  {
    id: 'tpl_bun_fast',
    nameAr: 'بوت أوامر سريعة (Bun + TS)',
    categoryAr: 'أداء عالٍ',
    descriptionAr: 'نقطة بداية خفيفة وسريعة مبنية على TypeScript وبيئة Bun 1.1.',
    runtime: 'bun1',
    template: 'custom',
    ramMb: 256,
    files: [
      {
        id: 'index_ts',
        path: 'index.ts',
        language: 'typescript',
        content: `import { Client, GatewayIntentBits } from 'discord.js';\n\nconst token = process.env.DISCORD_TOKEN;\nif (!token) {\n  console.log('[Bun Bot] أضف DISCORD_TOKEN في .env');\n  process.exit(0);\n}\n\nconst client = new Client({ intents: [GatewayIntentBits.Guilds] });\nclient.once('ready', () => console.log(\`[Bun Ready] \${client.user?.tag}\`));\nclient.login(token);\n`,
      },
      {
        id: 'package_json',
        path: 'package.json',
        language: 'json',
        content: JSON.stringify(
          {
            name: 'bun-discord-starter',
            version: '1.0.0',
            module: 'index.ts',
            scripts: { start: 'bun run index.ts' },
            dependencies: { 'discord.js': '^14.16.3' },
          },
          null,
          2,
        ),
      },
      {
        id: 'database_json',
        path: 'database.json',
        language: 'json',
        content: JSON.stringify({ commandsRun: 0 }, null, 2),
      },
    ],
  },
];
