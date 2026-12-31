import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import type {
  AiChatMessage,
  AiDiagnosisResponse,
  BotFileDoc,
  BotLogDoc,
  BotRecoveryActionType,
  BotRuntime,
  DetectedTokenLocation,
  PendingBotAction,
} from '../src/types/hosting.ts';
import {
  getBotDirectorySummary,
  isSafeBotRelativePath,
  isSafeBotShellCommand,
  isSafeStartCommand,
  isValidNpmPackageName,
} from './botProcessManager.ts';
import {
  formatTokenLocationsForPrompt,
  getSafeDetectedTokens,
  redactTextSecrets,
  shouldSkipScanFile,
} from './tokenScanner.ts';

let cachedClient: GoogleGenAI | null = null;

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env['GEMINI_API_KEY'];
  if (!apiKey) {
    throw new Error('مفتاح GEMINI_API_KEY غير مهيأ على الخادم.');
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedClient;
}

const FREE_TIER_MODELS = ['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite'] as const;
const modelCooldownUntil = new Map<string, number>();

function isRateLimitError(err: unknown): boolean {
  const anyErr = err as { status?: number; code?: number; message?: string } | null;
  if (!anyErr) return false;
  if (anyErr.status === 429 || anyErr.code === 429) return true;
  const msg = String(anyErr.message || '');
  return /\b429\b|RESOURCE_EXHAUSTED|rate\s*limit|quota/i.test(msg);
}

function parseRetryDelayMs(err: unknown): number {
  const msg = String((err as { message?: string } | null)?.message || '');
  const retryMatch = msg.match(/retry in\s+(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?/i);
  if (retryMatch) {
    const h = Number(retryMatch[1] || 0);
    const m = Number(retryMatch[2] || 0);
    const s = Number(retryMatch[3] || 0);
    const total = (h * 3600 + m * 60 + s) * 1000;
    if (total > 0) return Math.min(total, 6 * 3600 * 1000);
  }
  // Short default cooldown (15 minutes) for generic 429s so we try fallback immediately.
  return 15 * 60 * 1000;
}

type GeminiInputBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; mime_type: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'; data: string };

async function callGeminiJsonWithFallback(params: {
  ai: GoogleGenAI;
  input: string | GeminiInputBlock[];
  systemInstruction: string;
  schema: Record<string, unknown>;
}) {
  const now = Date.now();
  const ordered = [
    ...FREE_TIER_MODELS.filter((m) => (modelCooldownUntil.get(m) || 0) <= now),
    ...FREE_TIER_MODELS.filter((m) => (modelCooldownUntil.get(m) || 0) > now),
  ];

  let lastErr: unknown = null;
  let allRateLimited = true;
  for (const model of ordered) {
    if ((modelCooldownUntil.get(model) || 0) > now && ordered.some((m) => (modelCooldownUntil.get(m) || 0) <= now)) {
      continue;
    }
    try {
      const interaction = await params.ai.interactions.create({
        model,
        input: params.input,
        system_instruction: params.systemInstruction,
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: params.schema,
        },
      });
      return interaction;
    } catch (err) {
      lastErr = err;
      if (isRateLimitError(err)) {
        modelCooldownUntil.set(model, Date.now() + parseRetryDelayMs(err));
        continue;
      }
      allRateLimited = false;
      throw err;
    }
  }

  if (allRateLimited && isRateLimitError(lastErr)) {
    const rawMsg = String((lastErr as { message?: string } | null)?.message || '');
    const waitHint = rawMsg.match(/retry in\s+[^\s.]+/i)?.[0] || '';
    throw new Error(
      `انتهت الحصة المجانية اليومية لكل نماذج الذكاء الاصطناعي المتاحة حالياً (${waitHint ? `حاول بعد ${waitHint.replace(/^retry in\s+/i, '')}` : 'حاول لاحقاً'})، أو قم بترقية الخطة من https://aistudio.google.com/rate-limit`,
    );
  }
  throw lastErr instanceof Error ? lastErr : new Error('تعذر الاتصال بالذكاء الاصطناعي.');
}

const DIAGNOSIS_SCHEMA = {
  type: 'object',
  properties: {
    summary: {
      type: 'string',
      description: 'Short clear Arabic summary of the startup/runtime problem and where tokens were detected.',
    },
    rootCause: {
      type: 'string',
      description: 'Clear Arabic explanation of the exact root cause (or confirm tokens/config are valid).',
    },
    steps: {
      type: 'array',
      items: { type: 'string' },
      description: 'Ordered actionable Arabic steps to fix or run the bot.',
    },
    whatWillHappenAr: {
      type: 'array',
      items: { type: 'string' },
      description: 'Clear Arabic bullet points describing EXACTLY what will happen on the server if the user approves the recommended action.',
    },
    recommendedAction: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          enum: [
            'none',
            'npm_install_ignore_scripts',
            'npm_install_force',
            'install_missing_package',
            'update_start_command',
            'apply_code_fix',
          ],
          description: 'Single safest recommended recovery action that requires user approval BEFORE executing.',
        },
        titleAr: {
          type: 'string',
          description: 'Short Arabic action title shown on the approval card.',
        },
        reasonAr: {
          type: 'string',
          description: 'Short Arabic explanation of why this action fixes the error.',
        },
        targetPackage: {
          type: 'string',
          description: 'Exact npm package name ONLY when type is install_missing_package, else empty string.',
        },
        riskLevel: {
          type: 'string',
          enum: ['low', 'medium'],
          description: 'low for safe installs/fixes, medium for --force or code changes.',
        },
        riskNoteAr: {
          type: 'string',
          description: 'Short Arabic note about any risk or side effect before the user approves.',
        },
      },
      required: ['type', 'titleAr', 'reasonAr', 'targetPackage', 'riskLevel', 'riskNoteAr'],
    },
    suggestedFix: {
      type: 'object',
      properties: {
        hasCodeFix: {
          type: 'boolean',
          description: 'True only if replacing a file content directly fixes a real bug (never replace redacted tokens with placeholders!).',
        },
        targetFilePath: {
          type: 'string',
          description: 'Exact file path from the provided files (or empty string if no code fix).',
        },
        explanation: {
          type: 'string',
          description: 'Short Arabic explanation of what the proposed code fix changes.',
        },
        fixedContent: {
          type: 'string',
          description: 'Full corrected file content if hasCodeFix is true, otherwise empty string.',
        },
        suggestedStartCommand: {
          type: 'string',
          description: 'Optional corrected start command if the start command is wrong.',
        },
      },
      required: ['hasCodeFix', 'targetFilePath', 'explanation', 'fixedContent'],
    },
  },
  required: ['summary', 'rootCause', 'steps', 'whatWillHappenAr', 'recommendedAction', 'suggestedFix'],
} as const;

export interface DiagnoseInput {
  botName: string;
  runtime: BotRuntime;
  startCommand: string;
  hasToken: boolean;
  tokenSourceLabel?: string;
  envKeys: string[];
  files: BotFileDoc[];
  logs: BotLogDoc[];
  detectedTokens?: DetectedTokenLocation[];
  userNote?: string;
  botWorkDir?: string;
}

function filePriority(filePath: string): number {
  const lower = filePath.toLowerCase();
  const base = lower.split('/').pop() || lower;
  if (/(^|\/)(config|settings|bots|tokens)\.json$/.test(lower)) return 0;
  if (base === '.env' || base.endsWith('.env')) return 1;
  if (/^(index|bot|main|app|start)\.(js|mjs|cjs|ts|py)$/.test(base)) return 2;
  if (base === 'package.json' || base === 'requirements.txt') return 3;
  if (lower.endsWith('.json')) return 4;
  return 5;
}

interface RawDiagnosisJson {
  summary?: string;
  rootCause?: string;
  steps?: unknown[];
  whatWillHappenAr?: unknown[];
  recommendedAction?: {
    type?: BotRecoveryActionType;
    titleAr?: string;
    reasonAr?: string;
    targetPackage?: string;
    riskLevel?: 'low' | 'medium';
    riskNoteAr?: string;
  };
  suggestedFix?: {
    hasCodeFix?: boolean;
    targetFilePath?: string;
    explanation?: string;
    fixedContent?: string;
    suggestedStartCommand?: string;
  };
}

function buildValidatedProposedAction(
  parsed: RawDiagnosisJson,
  hasSafeCodeFix: boolean,
  botWorkDir?: string,
): PendingBotAction | null {
  const rec = parsed.recommendedAction;
  const actionType = rec?.type;
  const riskLevel: 'low' | 'medium' = rec?.riskLevel === 'medium' ? 'medium' : 'low';
  const summary = typeof parsed.summary === 'string' ? parsed.summary : 'تم اكتشاف مشكلة أثناء تشغيل البوت.';
  const rootCause = typeof parsed.rootCause === 'string' ? parsed.rootCause : summary;
  const whatWillHappenAr = Array.isArray(parsed.whatWillHappenAr)
    ? parsed.whatWillHappenAr.map((x) => String(x)).filter(Boolean).slice(0, 6)
    : [];

  if (actionType === 'npm_install_ignore_scripts') {
    return {
      id: crypto.randomUUID(),
      type: 'npm_install_ignore_scripts',
      source: 'ai_gemini',
      titleAr: rec?.titleAr || 'إعادة تثبيت المكتبات مع تخطي السكربتات المتعطلة',
      problemAr: summary,
      reasonAr: rec?.reasonAr || rootCause,
      commandPreview: 'npm install --no-audit --no-fund --legacy-peer-deps --ignore-scripts',
      whatWillHappenAr:
        whatWillHappenAr.length > 0
          ? whatWillHappenAr
          : [
              'سيتم تثبيت جميع المكتبات داخل مجلد البوت بدون تشغيل السكربتات الفرعية المتعطلة.',
              'لن يتم تعديل أو حذف ملفاتك البرمجية أو التوكنات.',
              'بعد النجاح سيتم تشغيل البوت تلقائياً.',
            ],
      riskLevel,
      riskNoteAr:
        rec?.riskNoteAr || 'منخفضة — قد تحتاج لاحقاً لملف yt-dlp.exe أو ffmpeg فقط إذا احتاجها بوت الصوت.',
      payload: {},
      botWorkDir,
      createdAtMs: Date.now(),
    };
  }

  if (actionType === 'npm_install_force') {
    return {
      id: crypto.randomUUID(),
      type: 'npm_install_force',
      source: 'ai_gemini',
      titleAr: rec?.titleAr || 'تجاوز تعارض المكتبات وإعادة التثبيت (--force --ignore-scripts)',
      problemAr: summary,
      reasonAr: rec?.reasonAr || rootCause,
      commandPreview: 'npm install --no-audit --no-fund --force --ignore-scripts',
      whatWillHappenAr:
        whatWillHappenAr.length > 0
          ? whatWillHappenAr
          : [
              'سيتم فرض تثبيت حزم package.json داخل مجلد البوت وتجاوز تعارضات peerDependencies.',
              'سيتم تخطي السكربتات المتعطلة بدون المساس بملفات الكود أو التوكنات.',
              'بعد النجاح سيتم تشغيل البوت تلقائياً.',
            ],
      riskLevel: 'medium',
      riskNoteAr:
        rec?.riskNoteAr || 'متوسطة — يفضّل تجربة أوامر البوت بعد التشغيل للتأكد من توافق الحزم.',
      payload: {},
      botWorkDir,
      createdAtMs: Date.now(),
    };
  }

  if (actionType === 'install_missing_package') {
    const pkg = rec?.targetPackage?.trim() || '';
    if (!isValidNpmPackageName(pkg)) return null;
    return {
      id: crypto.randomUUID(),
      type: 'install_missing_package',
      source: 'ai_gemini',
      titleAr: rec?.titleAr || `تثبيت المكتبة الناقصة: ${pkg}`,
      problemAr: summary,
      reasonAr: rec?.reasonAr || rootCause,
      commandPreview: `npm install ${pkg} --no-audit --no-fund --legacy-peer-deps --ignore-scripts`,
      whatWillHappenAr:
        whatWillHappenAr.length > 0
          ? whatWillHappenAr
          : [
              `سيتم تثبيت الحزمة ${pkg} داخل مجلد البوت فقط.`,
              'لن يتم تعديل أو حذف ملفاتك البرمجية أو التوكنات.',
              'بعد النجاح سيتم تشغيل البوت تلقائياً.',
            ],
      riskLevel,
      riskNoteAr: rec?.riskNoteAr || 'منخفضة — إضافة مكتبة ناقصة فقط داخل مجلد البوت المعزول.',
      payload: { targetPackage: pkg },
      botWorkDir,
      createdAtMs: Date.now(),
    };
  }

  if (actionType === 'update_start_command') {
    const nextCmd = parsed.suggestedFix?.suggestedStartCommand?.trim() || '';
    if (!isSafeStartCommand(nextCmd)) return null;
    return {
      id: crypto.randomUUID(),
      type: 'update_start_command',
      source: 'ai_gemini',
      titleAr: rec?.titleAr || `تحديث أمر التشغيل إلى: ${nextCmd}`,
      problemAr: summary,
      reasonAr: rec?.reasonAr || rootCause,
      commandPreview: nextCmd,
      whatWillHappenAr:
        whatWillHappenAr.length > 0
          ? whatWillHappenAr
          : [
              `سيتم تغيير أمر التشغيل في إعدادات البوت إلى: ${nextCmd}`,
              'لن يتم تعديل أي ملفات كود أو توكنات.',
              'بعد الحفظ سيتم تشغيل البوت باستخدام الأمر الجديد.',
            ],
      riskLevel: 'low',
      riskNoteAr: rec?.riskNoteAr || 'منخفضة — تغيير أمر البدء فقط ويمكن التراجع عنه من الإعدادات.',
      payload: { suggestedStartCommand: nextCmd },
      botWorkDir,
      createdAtMs: Date.now(),
    };
  }

  if (actionType === 'apply_code_fix' && hasSafeCodeFix && parsed.suggestedFix?.targetFilePath && parsed.suggestedFix?.fixedContent) {
    const targetPath = parsed.suggestedFix.targetFilePath.trim();
    return {
      id: crypto.randomUUID(),
      type: 'apply_code_fix',
      source: 'ai_gemini',
      titleAr: rec?.titleAr || `تعديل الملف: ${targetPath}`,
      problemAr: summary,
      reasonAr: rec?.reasonAr || parsed.suggestedFix.explanation || rootCause,
      commandPreview: `تحديث محتوى الملف: ${targetPath}`,
      whatWillHappenAr:
        whatWillHappenAr.length > 0
          ? whatWillHappenAr
          : [
              `سيتم استبدال محتوى الملف ${targetPath} بالنسخة المصلحة التي يمكنك مراجعتها قبل الموافقة.`,
              'التوكنات والملفات الأخرى لن تتأثر.',
              'بعد الحفظ سيتم إعادة تشغيل البوت للتحقق من اختفاء المشكلة.',
            ],
      riskLevel: 'medium',
      riskNoteAr: rec?.riskNoteAr || 'متوسطة — يُنصح بمراجعة الكود المقترح قبل الضغط على موافقة وتنفيذ.',
      payload: {
        targetFilePath: targetPath,
        fixedContent: parsed.suggestedFix.fixedContent,
      },
      botWorkDir,
      createdAtMs: Date.now(),
    };
  }

  return null;
}

export async function diagnoseBotIssue(input: DiagnoseInput): Promise<AiDiagnosisResponse> {
  const ai = getGeminiClient();

  const detectedTokens = input.detectedTokens ?? getSafeDetectedTokens(input.files);

  const recentLogs = input.logs
    .slice(-80)
    .map((l) => `[${l.level.toUpperCase()}] ${redactTextSecrets(l.message)}`)
    .join('\n');

  const safeFiles = input.files
    .filter((f) => !shouldSkipScanFile(f.path))
    .sort((a, b) => filePriority(a.path) - filePriority(b.path))
    .slice(0, 15)
    .map((f) => `--- FILE: ${f.path} (${f.language}) ---\n${redactTextSecrets(f.content.slice(0, 7000))}`)
    .join('\n\n');

  const prompt = [
    `Bot Name: ${input.botName}`,
    `Runtime: ${input.runtime}`,
    `Host OS: ${process.platform} (${process.arch})`,
    `Host Node.js Version: ${process.version}`,
    `Start Command: ${input.startCommand}`,
    `Token available (from panel .env OR detected in files): ${input.hasToken ? `YES (${input.tokenSourceLabel || 'detected'})` : 'NO (MISSING)'}`,
    `Panel Environment Variable Keys (values hidden): ${input.envKeys.join(', ') || 'none'}`,
    input.userNote ? `User reported note: ${input.userNote}` : '',
    '',
    'Automatically Detected Token Locations (values redacted for security):',
    formatTokenLocationsForPrompt(detectedTokens),
    '',
    'Recent Console Logs:',
    recentLogs || '(No logs)',
    '',
    'Project Files (node_modules and lockfiles skipped, secrets redacted):',
    safeFiles || '(No files)',
  ]
    .filter(Boolean)
    .join('\n');

  const systemInstruction = [
    'You are a senior Discord bot hosting & DevOps engineer for Q1 Host.',
    'You have deep expertise diagnosing Node.js/Python Discord bots on Windows Server and Linux, including multi-bot config.json setups, npm postinstall script failures (such as @distube/yt-dlp/script/download.js on Windows/Node 26, ffmpeg-static, opusscript/@discordjs/opus), voice playback errors, missing modules, invalid JSON, bad start commands, and Discord Gateway Intents.',
    'CRITICAL APPROVAL POLICY: You must NEVER assume an action has already run. Always explain clearly in whatWillHappenAr EXACTLY what will happen on the server if the user approves your recommendedAction (which files/packages change, what stays untouched, whether the bot restarts afterward, and any side effects).',
    'When @distube/yt-dlp or any postinstall/native script crashes during npm install, set recommendedAction.type="npm_install_ignore_scripts".',
    'When peer dependency conflicts (ERESOLVE) block npm install even with --ignore-scripts, set recommendedAction.type="npm_install_force".',
    'When a specific module is missing ("Cannot find module"), set recommendedAction.type="install_missing_package" and targetPackage to the exact npm package name.',
    'IMPORTANT: Users do NOT have to put tokens inside the website .env panel! Projects often store one or MULTIPLE tokens directly inside files such as config.json (e.g. "bots": [{ "name": "Music 1", "token": "..." }]), settings.json, a project .env file, or source code.',
    'Secret values are replaced with <REDACTED_TOKEN:...> which means a REAL token IS present there — do NOT treat <REDACTED_TOKEN:...> as an invalid or missing token, and NEVER ask the user to move working tokens into .env.',
    'NEVER output a code fix that modifies a file containing <REDACTED_TOKEN:...>, because applying it would overwrite the user real token with redacted text!',
    'In clear, direct Arabic: give the exact root cause, mention every detected token location safely (file/label/jsonPath), recommend the single safest action for user approval, and respond ONLY in valid JSON matching the schema.',
  ].join(' ');

  const interaction = await callGeminiJsonWithFallback({
    ai,
    input: prompt,
    systemInstruction,
    schema: DIAGNOSIS_SCHEMA as unknown as Record<string, unknown>,
  });

  const rawText = interaction.output_text?.trim();
  if (!rawText) {
    throw new Error('لم يرجع نموذج الذكاء الاصطناعي تحليلاً صالحاً. يرجى المحاولة مرة أخرى.');
  }

  let parsed: RawDiagnosisJson;
  try {
    parsed = JSON.parse(rawText) as RawDiagnosisJson;
  } catch {
    throw new Error('تعذر قراءة رد الذكاء الاصطناعي بصيغة JSON.');
  }

  const rawFixed = typeof parsed.suggestedFix?.fixedContent === 'string' ? parsed.suggestedFix.fixedContent : '';
  const hasUnsafeRedaction = rawFixed.includes('<REDACTED_TOKEN:');
  const hasSafeCodeFix = Boolean(
    !hasUnsafeRedaction &&
      parsed.suggestedFix?.hasCodeFix &&
      parsed.suggestedFix?.targetFilePath &&
      rawFixed,
  );

  const proposedAction = buildValidatedProposedAction(parsed, hasSafeCodeFix, input.botWorkDir);
  const whatWillHappenAr = Array.isArray(parsed.whatWillHappenAr)
    ? parsed.whatWillHappenAr.map((s) => String(s)).filter(Boolean).slice(0, 6)
    : [];

  return {
    summary: typeof parsed.summary === 'string' ? parsed.summary : 'تعذر تحديد ملخص واضح.',
    rootCause: typeof parsed.rootCause === 'string' ? parsed.rootCause : 'راجع السجلات أعلاه للتفاصيل.',
    steps: Array.isArray(parsed.steps) ? parsed.steps.map((s: unknown) => String(s)).slice(0, 8) : [],
    whatWillHappenAr,
    suggestedFix: {
      hasCodeFix: hasSafeCodeFix,
      targetFilePath: typeof parsed.suggestedFix?.targetFilePath === 'string' ? parsed.suggestedFix.targetFilePath : '',
      explanation: typeof parsed.suggestedFix?.explanation === 'string' ? parsed.suggestedFix.explanation : '',
      fixedContent: hasUnsafeRedaction ? '' : rawFixed,
      suggestedStartCommand:
        typeof parsed.suggestedFix?.suggestedStartCommand === 'string'
          ? parsed.suggestedFix.suggestedStartCommand
          : undefined,
    },
    proposedAction,
    detectedTokens,
    analyzedAtMs: Date.now(),
  };
}

const CHAT_SCHEMA = {
  type: 'object',
  properties: {
    replyAr: {
      type: 'string',
      description: 'Friendly, expert, clear Arabic conversational response explaining findings, answering the user, and introducing any proposed action.',
    },
    action: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          enum: [
            'none',
            'npm_install_ignore_scripts',
            'npm_install_force',
            'install_missing_package',
            'run_shell_command',
            'update_start_command',
            'apply_code_fix',
            'delete_file',
            'set_env_var',
            'start_bot',
            'restart_bot',
            'stop_bot',
          ],
          description: 'Action to propose for explicit user approval. Use "none" if only answering a question.',
        },
        titleAr: { type: 'string', description: 'Short Arabic title for the approval card.' },
        reasonAr: { type: 'string', description: 'Why this action helps right now (in Arabic).' },
        whatWillHappenAr: {
          type: 'array',
          items: { type: 'string' },
          description: 'Clear Arabic bullet points explaining EXACTLY what will happen on the server if the user approves.',
        },
        riskLevel: { type: 'string', enum: ['low', 'medium'] },
        riskNoteAr: { type: 'string', description: 'Any side effect or precaution note in Arabic.' },
        targetPackage: { type: 'string', description: 'npm package name for install_missing_package.' },
        shellCommand: {
          type: 'string',
          description: 'Single safe command inside bot folder for run_shell_command (no &&, |, ;, rm, del, powershell, or C:\\ paths). Allowed heads: npm, npx, node, python, pip, bun, dir, ls, type, cat.',
        },
        suggestedStartCommand: { type: 'string', description: 'Start command for update_start_command.' },
        targetFilePath: { type: 'string', description: 'Relative file path for apply_code_fix or delete_file.' },
        fixedContent: { type: 'string', description: 'FULL file content for apply_code_fix (never include <REDACTED_TOKEN:...>).' },
        envKey: { type: 'string', description: 'Environment variable key for set_env_var.' },
        envValue: { type: 'string', description: 'Environment variable value for set_env_var.' },
        envIsSecret: { type: 'boolean', description: 'Whether env var is secret.' },
      },
      required: ['type', 'titleAr', 'reasonAr', 'whatWillHappenAr', 'riskLevel', 'riskNoteAr'],
    },
  },
  required: ['replyAr', 'action'],
} as const;

export interface AiChatImageInput {
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  data: string;
}

export interface ChatEngineerInput {
  botName: string;
  botStatus: string;
  runtime: BotRuntime;
  startCommand: string;
  botWorkDir?: string;
  hasToken: boolean;
  tokenSourceLabel?: string;
  envKeys: string[];
  files: BotFileDoc[];
  logs: BotLogDoc[];
  detectedTokens?: DetectedTokenLocation[];
  history: AiChatMessage[];
  userMessage: string;
  images?: AiChatImageInput[];
}

interface RawChatJson {
  replyAr?: string;
  action?: {
    type?: BotRecoveryActionType;
    titleAr?: string;
    reasonAr?: string;
    whatWillHappenAr?: unknown[];
    riskLevel?: 'low' | 'medium';
    riskNoteAr?: string;
    targetPackage?: string;
    shellCommand?: string;
    suggestedStartCommand?: string;
    targetFilePath?: string;
    fixedContent?: string;
    envKey?: string;
    envValue?: string;
    envIsSecret?: boolean;
  };
}

function buildValidatedChatAction(
  parsed: RawChatJson,
  botWorkDir?: string,
): PendingBotAction | null {
  const a = parsed.action;
  if (!a || !a.type || a.type === 'none') return null;

  const whatWillHappenAr = Array.isArray(a.whatWillHappenAr)
    ? a.whatWillHappenAr.map((x) => String(x)).filter(Boolean).slice(0, 6)
    : [];
  const riskLevel: 'low' | 'medium' = a.riskLevel === 'medium' ? 'medium' : 'low';
  const problemAr = a.reasonAr || 'إجراء مقترح من مهندس الذكاء الاصطناعي لحل المشكلة.';
  const base = {
    id: crypto.randomUUID(),
    source: 'ai_gemini' as const,
    problemAr,
    reasonAr: a.reasonAr || problemAr,
    whatWillHappenAr:
      whatWillHappenAr.length > 0
        ? whatWillHappenAr
        : ['سيتم تنفيذ هذا الإجراء داخل مجلد البوت فقط بعد موافقتك.'],
    riskLevel,
    riskNoteAr: a.riskNoteAr || 'راجع تفاصيل الأمر أعلاه قبل الموافقة.',
    botWorkDir,
    createdAtMs: Date.now(),
  };

  if (a.type === 'npm_install_ignore_scripts') {
    return {
      ...base,
      type: 'npm_install_ignore_scripts',
      titleAr: a.titleAr || 'تثبيت المكتبات مع تخطي السكربتات المتعطلة',
      commandPreview: 'npm install --no-audit --no-fund --legacy-peer-deps --ignore-scripts',
      payload: {},
    };
  }

  if (a.type === 'npm_install_force') {
    return {
      ...base,
      type: 'npm_install_force',
      riskLevel: 'medium',
      titleAr: a.titleAr || 'تثبيت إجباري للمكتبات (--force --ignore-scripts)',
      commandPreview: 'npm install --no-audit --no-fund --force --ignore-scripts',
      payload: {},
    };
  }

  if (a.type === 'install_missing_package') {
    const pkg = a.targetPackage?.trim() || '';
    if (!isValidNpmPackageName(pkg)) return null;
    return {
      ...base,
      type: 'install_missing_package',
      titleAr: a.titleAr || `تثبيت المكتبة: ${pkg}`,
      commandPreview: `npm install ${pkg} --no-audit --no-fund --legacy-peer-deps --ignore-scripts`,
      payload: { targetPackage: pkg },
    };
  }

  if (a.type === 'run_shell_command') {
    const cmd = a.shellCommand?.trim() || '';
    if (!isSafeBotShellCommand(cmd).ok) return null;
    return {
      ...base,
      type: 'run_shell_command',
      titleAr: a.titleAr || `تنفيذ أمر: ${cmd}`,
      commandPreview: cmd,
      payload: { shellCommand: cmd },
    };
  }

  if (a.type === 'update_start_command') {
    const nextCmd = a.suggestedStartCommand?.trim() || '';
    if (!isSafeStartCommand(nextCmd)) return null;
    return {
      ...base,
      type: 'update_start_command',
      titleAr: a.titleAr || `تغيير أمر التشغيل إلى: ${nextCmd}`,
      commandPreview: nextCmd,
      payload: { suggestedStartCommand: nextCmd },
    };
  }

  if (a.type === 'apply_code_fix') {
    const targetPath = a.targetFilePath?.trim() || '';
    const content = typeof a.fixedContent === 'string' ? a.fixedContent : '';
    if (!isSafeBotRelativePath(targetPath) || !content || content.includes('<REDACTED_TOKEN:')) {
      return null;
    }
    return {
      ...base,
      type: 'apply_code_fix',
      riskLevel: 'medium',
      titleAr: a.titleAr || `تعديل / إنشاء الملف: ${targetPath}`,
      commandPreview: `حفظ الملف: ${targetPath} (${content.split('\n').length} سطر)`,
      payload: { targetFilePath: targetPath, fixedContent: content },
    };
  }

  if (a.type === 'delete_file') {
    const targetPath = a.targetFilePath?.trim() || '';
    if (!isSafeBotRelativePath(targetPath)) return null;
    return {
      ...base,
      type: 'delete_file',
      riskLevel: 'medium',
      titleAr: a.titleAr || `حذف الملف: ${targetPath}`,
      commandPreview: `DELETE ${targetPath}`,
      payload: { targetFilePath: targetPath },
    };
  }

  if (a.type === 'set_env_var') {
    const key = a.envKey?.trim().toUpperCase() || '';
    const value = typeof a.envValue === 'string' ? a.envValue : '';
    if (!/^[A-Z_][A-Z0-9_]*$/.test(key) || value.includes('<REDACTED_TOKEN:')) return null;
    return {
      ...base,
      type: 'set_env_var',
      titleAr: a.titleAr || `تحديث المتغير ${key} في .env`,
      commandPreview: `${key}=${a.envIsSecret ? '••••••••' : value}`,
      payload: { envKey: key, envValue: value, envIsSecret: Boolean(a.envIsSecret) },
    };
  }

  if (a.type === 'start_bot' || a.type === 'restart_bot' || a.type === 'stop_bot') {
    const labelMap = {
      start_bot: 'تشغيل البوت الآن',
      restart_bot: 'إعادة تشغيل البوت الآن',
      stop_bot: 'إيقاف البوت الآن',
    };
    return {
      ...base,
      type: a.type,
      titleAr: a.titleAr || labelMap[a.type],
      commandPreview: labelMap[a.type],
      payload: {},
    };
  }

  return null;
}

export async function chatWithBotEngineer(input: ChatEngineerInput): Promise<{
  replyAr: string;
  proposedAction: PendingBotAction | null;
}> {
  const ai = getGeminiClient();
  const detectedTokens = input.detectedTokens ?? getSafeDetectedTokens(input.files);

  const diskSummary = input.botWorkDir
    ? getBotDirectorySummary(input.botWorkDir, input.runtime)
    : 'Disk path unavailable';

  const recentLogs = input.logs
    .slice(-100)
    .map((l) => `[${l.level.toUpperCase()}] ${redactTextSecrets(l.message)}`)
    .join('\n');

  const safeFiles = input.files
    .filter((f) => !shouldSkipScanFile(f.path))
    .sort((a, b) => filePriority(a.path) - filePriority(b.path))
    .slice(0, 18)
    .map((f) => `--- FILE: ${f.path} (${f.language}) ---\n${redactTextSecrets(f.content.slice(0, 7500))}`)
    .join('\n\n');

  const transcript = input.history
    .slice(-16)
    .map((m) => {
      const who = m.role === 'user' ? 'USER' : m.role === 'assistant' ? 'AI' : 'SYSTEM_RESULT';
      const imgNote = m.attachments?.length ? ` [أرفق المستخدم ${m.attachments.length} صورة]` : '';
      const extra = m.commandOutput ? `\n[OUTPUT exit=${m.exitCode ?? '?'}]\n${redactTextSecrets(m.commandOutput.slice(-2500))}` : '';
      return `${who}: ${redactTextSecrets(m.content)}${imgNote}${extra}`;
    })
    .join('\n\n');

  const prompt = [
    '=== BOT CONTEXT ===',
    `Bot Name: ${input.botName}`,
    `Current Status: ${input.botStatus}`,
    `Runtime: ${input.runtime}`,
    `Host OS: ${process.platform} (${process.arch}) | Node: ${process.version}`,
    `Start Command: ${input.startCommand}`,
    `Token Available: ${input.hasToken ? `YES (${input.tokenSourceLabel || 'detected'})` : 'NO'}`,
    `Panel .env Keys (values hidden): ${input.envKeys.join(', ') || 'none'}`,
    '',
    '=== DISK & NODE_MODULES STATUS ===',
    diskSummary,
    '',
    '=== DETECTED TOKEN LOCATIONS (values redacted) ===',
    formatTokenLocationsForPrompt(detectedTokens),
    '',
    '=== RECENT CONSOLE LOGS (last 100 lines) ===',
    recentLogs || '(No logs)',
    '',
    '=== PROJECT FILES (secrets redacted) ===',
    safeFiles || '(No files)',
    '',
    '=== CONVERSATION HISTORY ===',
    transcript || '(Start of conversation)',
    '',
    '=== NEW USER MESSAGE ===',
    input.userMessage,
  ].join('\n');

  const systemInstruction = [
    'You are the dedicated, ultra-smart AI DevOps Engineer inside Q1 Host for this exact Discord bot.',
    'You can talk naturally in Arabic with the user like a senior engineer solving the problem WITH them step by step.',
    'You have FULL visibility into the bot logs, files, disk/node_modules status, OS, Node.js version, and command outputs.',
    'You can propose ANY of these actions (ALWAYS requiring explicit user approval via the built-in Approval Card before execution):',
    '- npm_install_ignore_scripts: reinstall all deps skipping crashing postinstall scripts (fixes @distube/yt-dlp/script/download.js on Windows/Node 26!)',
    '- npm_install_force: force reinstall ignoring peer conflicts',
    '- install_missing_package: install one specific npm package (set targetPackage)',
    '- run_shell_command: run ONE safe command strictly inside the bot folder (allowed heads: npm, npx, node, python, pip, bun, dir, ls, type, cat — NO &&, |, ;, rm, del, powershell, or C:\\ paths! Great for `node fix-ytdlp.js`, `npm ls`, `npm uninstall x`, `dir`, `node -v`, etc.)',
    '- apply_code_fix: create or edit ANY project file (provide FULL content in fixedContent; NEVER include <REDACTED_TOKEN:...> or overwrite files containing real redacted tokens!)',
    '- delete_file: delete a project file (targetFilePath)',
    '- update_start_command: change bot startCommand (suggestedStartCommand)',
    '- set_env_var: add/update an env variable (envKey, envValue, envIsSecret)',
    '- start_bot / restart_bot / stop_bot: control the bot process directly',
    'ALWAYS explain clearly in replyAr AND in action.whatWillHappenAr what you found and EXACTLY what will happen when the user clicks Approve.',
    'If the bot needs a library installed or a command run right now, propose the single best next action directly so the user can approve with one click!',
    'If `node node_modules/ffmpeg-static/install.js` prints `ffmpeg is installed already.` yet the bot still says `ffmpeg is not installed`, inspect the actual binary size/version (`node -e "const p=require(\'ffmpeg-static\');const fs=require(\'fs\');console.log(p,fs.existsSync(p)?fs.statSync(p).size:\'missing\')"`), check the bot code/library expecting ffmpeg (e.g. DisTube/ytdl/fluent-ffmpeg), or restart the bot after install.',
    'If the user attaches screenshots (Discord error messages, console logs, PowerShell outputs, VPS screens), read EVERY detail and path visible in the image carefully and use it to diagnose and propose the best approval-gated action!',
    'Remember: tokens shown as <REDACTED_TOKEN:...> ARE real working tokens — do NOT tell the user their token is missing or broken just because it is redacted.',
    'Respond ONLY in valid JSON matching the schema.',
  ].join(' ');

  const multimodalInput: string | GeminiInputBlock[] =
    input.images && input.images.length > 0
      ? [
          ...input.images.map((img) => ({
            type: 'image' as const,
            mime_type: img.mimeType,
            data: img.data,
          })),
          { type: 'text' as const, text: prompt },
        ]
      : prompt;

  const interaction = await callGeminiJsonWithFallback({
    ai,
    input: multimodalInput,
    systemInstruction,
    schema: CHAT_SCHEMA as unknown as Record<string, unknown>,
  });

  const rawText = interaction.output_text?.trim();
  if (!rawText) {
    throw new Error('لم يرسل الذكاء الاصطناعي رداً. يرجى المحاولة مرة أخرى.');
  }

  let parsed: RawChatJson;
  try {
    parsed = JSON.parse(rawText) as RawChatJson;
  } catch {
    throw new Error('تعذر قراءة رد الذكاء الاصطناعي بصيغة JSON.');
  }

  const replyAr =
    typeof parsed.replyAr === 'string' && parsed.replyAr.trim()
      ? parsed.replyAr.trim()
      : 'فحصت ملفات البوت وسجلاته. كيف تحب نكمل؟';

  const proposedAction = buildValidatedChatAction(parsed, input.botWorkDir);
  return { replyAr, proposedAction };
}

const COMMAND_GEN_SCHEMA = {
  type: 'object',
  properties: {
    filePath: { type: 'string' },
    explanationAr: { type: 'string' },
    code: { type: 'string' },
  },
  required: ['filePath', 'explanationAr', 'code'],
} as const;

export async function generateDiscordBotCommand(input: {
  botName: string;
  runtime: BotRuntime;
  commandDescription: string;
  existingFilePaths: string[];
}): Promise<{ filePath: string; explanationAr: string; code: string }> {
  const ai = getGeminiClient();
  const ext = input.runtime === 'python312' ? 'py' : input.runtime === 'bun1' ? 'ts' : 'js';
  const libHint =
    input.runtime === 'python312'
      ? 'discord.py (async/await, app_commands or commands.Bot)'
      : 'discord.js v14 (CommonJS module.exports or SlashCommandBuilder)';

  const prompt = [
    `Bot name: ${input.botName}`,
    `Runtime: ${input.runtime} (${libHint})`,
    `Existing files: ${input.existingFilePaths.slice(0, 30).join(', ') || 'none'}`,
    `User requested command: ${input.commandDescription}`,
    `Generate a clean, secure, production-ready standalone command file (e.g. commands/example.${ext}) with safe error handling and Arabic replies where appropriate.`,
    `Do NOT hardcode tokens or secrets. Do NOT use eval/exec/child_process.`,
  ].join('\n');

  const interaction = await callGeminiJsonWithFallback({
    ai,
    input: prompt,
    systemInstruction:
      'You are an expert Discord bot developer. Return ONLY valid JSON matching the schema with a safe relative filePath, concise Arabic explanationAr, and complete clean code.',
    schema: COMMAND_GEN_SCHEMA as unknown as Record<string, unknown>,
  });

  const rawText = interaction.output_text?.trim();
  if (!rawText) throw new Error('لم يرسل الذكاء الاصطناعي كود الأمر.');
  const parsed = JSON.parse(rawText) as { filePath?: string; explanationAr?: string; code?: string };
  const filePath = String(parsed.filePath || `commands/new_command.${ext}`).replace(/\\/g, '/').trim();
  if (!isSafeBotRelativePath(filePath)) {
    throw new Error('مسار الملف المقترح غير آمن.');
  }
  const code = String(parsed.code || '').trim();
  if (!code) throw new Error('كود الأمر فارغ.');
  return {
    filePath,
    explanationAr: String(parsed.explanationAr || 'تم توليد الأمر بنجاح جاهز للإضافة إلى ملفات البوت.'),
    code,
  };
}

