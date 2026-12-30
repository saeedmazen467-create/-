import { GoogleGenAI } from '@google/genai';
import type {
  AiDiagnosisResponse,
  BotFileDoc,
  BotLogDoc,
  BotRuntime,
  DetectedTokenLocation,
} from '../src/types/hosting.ts';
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
  required: ['summary', 'rootCause', 'steps', 'suggestedFix'],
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
    'IMPORTANT: Users do NOT have to put tokens inside the website .env panel! Projects often store one or MULTIPLE tokens directly inside files such as config.json (e.g. "bots": [{ "name": "Music 1", "token": "..." }]), settings.json, a project .env file, or source code.',
    'Secret values are replaced with <REDACTED_TOKEN:...> which means a REAL token IS present there — do NOT treat <REDACTED_TOKEN:...> as an invalid or missing token, and NEVER ask the user to move working tokens into .env.',
    'NEVER output a code fix that modifies a file containing <REDACTED_TOKEN:...>, because applying it would overwrite the user real token with redacted text!',
    'In clear, direct Arabic: give the exact root cause, mention every detected token location safely (file/label/jsonPath), recommend exact commands or code fixes (e.g., --ignore-scripts or fixing package.json/entry command), and set suggestedFix.hasCodeFix=true with the FULL fixed file content whenever a clean safe file fix solves the bug.',
    'Respond ONLY in valid JSON matching the schema.',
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

  let parsed: Partial<AiDiagnosisResponse>;
  try {
    parsed = JSON.parse(rawText) as Partial<AiDiagnosisResponse>;
  } catch {
    throw new Error('تعذر قراءة رد الذكاء الاصطناعي بصيغة JSON.');
  }

  // Extra safety: never allow suggestedFix to overwrite a file with <REDACTED_TOKEN:...>
  const rawFixed = typeof parsed.suggestedFix?.fixedContent === 'string' ? parsed.suggestedFix.fixedContent : '';
  const hasUnsafeRedaction = rawFixed.includes('<REDACTED_TOKEN:');

  return {
    summary: typeof parsed.summary === 'string' ? parsed.summary : 'تعذر تحديد ملخص واضح.',
    rootCause: typeof parsed.rootCause === 'string' ? parsed.rootCause : 'راجع السجلات أعلاه للتفاصيل.',
    steps: Array.isArray(parsed.steps) ? parsed.steps.map((s: unknown) => String(s)).slice(0, 8) : [],
    suggestedFix: {
      hasCodeFix: Boolean(
        !hasUnsafeRedaction &&
          parsed.suggestedFix?.hasCodeFix &&
          parsed.suggestedFix?.targetFilePath &&
          rawFixed,
      ),
      targetFilePath: typeof parsed.suggestedFix?.targetFilePath === 'string' ? parsed.suggestedFix.targetFilePath : '',
      explanation: typeof parsed.suggestedFix?.explanation === 'string' ? parsed.suggestedFix.explanation : '',
      fixedContent: hasUnsafeRedaction ? '' : rawFixed,
      suggestedStartCommand:
        typeof parsed.suggestedFix?.suggestedStartCommand === 'string'
          ? parsed.suggestedFix.suggestedStartCommand
          : undefined,
    },
    detectedTokens,
    analyzedAtMs: Date.now(),
  };
}
