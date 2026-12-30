import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import type {
  AiDiagnosisResponse,
  BotFileDoc,
  BotLogDoc,
  BotRecoveryActionType,
  BotRuntime,
  DetectedTokenLocation,
  PendingBotAction,
} from '../src/types/hosting.ts';
import { isSafeStartCommand, isValidNpmPackageName } from './botProcessManager.ts';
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

  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    input: prompt,
    system_instruction: systemInstruction,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: DIAGNOSIS_SCHEMA as unknown as Record<string, unknown>,
    },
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
