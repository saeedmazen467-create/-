import { GoogleGenAI } from '@google/genai';
import type { AiDiagnosisResponse, BotFileDoc, BotLogDoc, BotRuntime } from '../src/types/hosting.ts';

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
      description: 'Short clear Arabic summary of the startup/runtime problem.',
    },
    rootCause: {
      type: 'string',
      description: 'Clear Arabic explanation of the exact root cause.',
    },
    steps: {
      type: 'array',
      items: { type: 'string' },
      description: 'Ordered actionable Arabic steps to fix the issue.',
    },
    suggestedFix: {
      type: 'object',
      properties: {
        hasCodeFix: {
          type: 'boolean',
          description: 'True only if replacing a file content directly fixes the issue.',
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
  envKeys: string[];
  files: BotFileDoc[];
  logs: BotLogDoc[];
  userNote?: string;
}

export async function diagnoseBotIssue(input: DiagnoseInput): Promise<AiDiagnosisResponse> {
  const ai = getGeminiClient();

  const recentLogs = input.logs
    .slice(-45)
    .map((l) => `[${l.level.toUpperCase()}] ${l.message}`)
    .join('\n');

  const safeFiles = input.files
    .filter((f) => f.path !== '.env' && !f.path.toLowerCase().endsWith('.env'))
    .slice(0, 8)
    .map((f) => `--- FILE: ${f.path} (${f.language}) ---\n${f.content.slice(0, 6000)}`)
    .join('\n\n');

  const prompt = [
    `Bot Name: ${input.botName}`,
    `Runtime: ${input.runtime}`,
    `Start Command: ${input.startCommand}`,
    `DISCORD_TOKEN configured in .env: ${input.hasToken ? 'YES' : 'NO (MISSING)'}`,
    `Environment Variable Keys (values hidden): ${input.envKeys.join(', ') || 'none'}`,
    input.userNote ? `User reported note: ${input.userNote}` : '',
    '',
    'Recent Console Logs:',
    recentLogs || '(No logs)',
    '',
    'Project Files:',
    safeFiles || '(No files)',
  ]
    .filter(Boolean)
    .join('\n');

  const systemInstruction = [
    'You are an expert Discord bot hosting engineer for Q1 Host.',
    'Analyze the Discord bot runtime, logs, start command, environment variable availability (never ask for or invent real secrets/tokens), and source files.',
    'Respond ONLY in valid JSON matching the schema. All explanations, summaries, and steps MUST be written in clear Arabic.',
    'If a code file has a bug (syntax error, wrong import, missing check, invalid JSON, bad event name, etc.), set suggestedFix.hasCodeFix to true, set targetFilePath to the EXACT path from Project Files, and return the COMPLETE corrected file in fixedContent so the user can review and approve it.',
    'If the only problem is a missing DISCORD_TOKEN or external portal setting (like MessageContent Intent), set hasCodeFix to false unless the code itself also lacks safe handling or a clear bug.',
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

  return {
    summary: typeof parsed.summary === 'string' ? parsed.summary : 'تعذر تحديد ملخص واضح.',
    rootCause: typeof parsed.rootCause === 'string' ? parsed.rootCause : 'راجع السجلات أعلاه للتفاصيل.',
    steps: Array.isArray(parsed.steps) ? parsed.steps.map((s: unknown) => String(s)).slice(0, 8) : [],
    suggestedFix: {
      hasCodeFix: Boolean(parsed.suggestedFix?.hasCodeFix && parsed.suggestedFix?.targetFilePath && parsed.suggestedFix?.fixedContent),
      targetFilePath: typeof parsed.suggestedFix?.targetFilePath === 'string' ? parsed.suggestedFix.targetFilePath : '',
      explanation: typeof parsed.suggestedFix?.explanation === 'string' ? parsed.suggestedFix.explanation : '',
      fixedContent: typeof parsed.suggestedFix?.fixedContent === 'string' ? parsed.suggestedFix.fixedContent : '',
      suggestedStartCommand:
        typeof parsed.suggestedFix?.suggestedStartCommand === 'string'
          ? parsed.suggestedFix.suggestedStartCommand
          : undefined,
    },
    analyzedAtMs: Date.now(),
  };
}
