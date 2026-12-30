import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  BotEnvVarDoc,
  BotFileDoc,
  BotRuntime,
  DiscordBotDoc,
  LogLevel,
  PendingBotAction,
} from '../src/types/hosting.ts';
import { redactTextSecrets } from './tokenScanner.ts';

const BOTS_ROOT = path.resolve(process.cwd(), 'data', 'bots');
const UNSAFE_CMD_CHARS = /[;&|`$<>()\r\n]/;

interface RunningBotEntry {
  botId: string;
  runId: string;
  proc: ChildProcess | null;
  pid: number | null;
  startedAtMs: number;
  stopping: boolean;
  installing: boolean;
}

const runningBots = new Map<string, RunningBotEntry>();
const latestRunIds = new Map<string, string>();

export function sanitizeBotFolderId(botId: string): string {
  const safe = botId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
  if (!safe || safe === '.' || safe === '..') {
    throw new Error('معرّف البوت غير صالح.');
  }
  return safe;
}

export function getBotWorkDir(botId: string, baseRoot = BOTS_ROOT): string {
  const safeId = sanitizeBotFolderId(botId);
  const resolved = path.resolve(baseRoot, safeId);
  const rootWithSep = path.resolve(baseRoot) + path.sep;
  if (!resolved.startsWith(rootWithSep)) {
    throw new Error('مسار مجلد البوت غير آمن.');
  }
  return resolved;
}

export function isSafeBotRelativePath(rawPath: string): boolean {
  if (!rawPath || typeof rawPath !== 'string') return false;
  if (rawPath.includes('\0') || rawPath.includes('..')) return false;
  const normalized = rawPath.replace(/\\/g, '/').trim();
  if (!normalized || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return false;
  const lower = normalized.toLowerCase();
  if (lower.startsWith('node_modules/') || lower.includes('/node_modules/')) return false;
  const base = lower.split('/').pop() || lower;
  if (base === '.package-lock.json' || lower.startsWith('.git/') || lower.includes('/.git/')) return false;
  return true;
}

export function materializeBotFiles(
  botId: string,
  files: BotFileDoc[],
  envVars: BotEnvVarDoc[],
  baseRoot = BOTS_ROOT,
): { botDir: string; writtenCount: number; skippedCount: number } {
  const botDir = getBotWorkDir(botId, baseRoot);
  fs.mkdirSync(botDir, { recursive: true });
  const rootWithSep = botDir + path.sep;

  let writtenCount = 0;
  let skippedCount = 0;
  let hasUploadedEnvFile = false;

  for (const file of files) {
    if (!isSafeBotRelativePath(file.path)) {
      skippedCount++;
      continue;
    }
    const cleanRel = file.path.replace(/\\/g, '/').trim().replace(/^\.\//, '');
    const target = path.resolve(botDir, cleanRel);
    if (!target.startsWith(rootWithSep)) {
      skippedCount++;
      continue;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.content, 'utf8');
    if (cleanRel.toLowerCase() === '.env') {
      hasUploadedEnvFile = true;
    }
    writtenCount++;
  }

  // Write panel envVars into .env only if no uploaded .env file exists (or merge missing keys)
  const validPanelEnvs = envVars.filter((e) => e.key && /^[A-Za-z_][A-Za-z0-9_]*$/.test(e.key) && e.value.trim());
  if (validPanelEnvs.length > 0 && !hasUploadedEnvFile) {
    const envLines = validPanelEnvs.map((e) => `${e.key}=${e.value}`);
    fs.writeFileSync(path.join(botDir, '.env'), envLines.join('\n') + '\n', {
      encoding: 'utf8',
      mode: 0o600,
    });
  }

  return { botDir, writtenCount, skippedCount };
}

export function buildIsolatedBotEnv(
  envVars: BotEnvVarDoc[],
  resolvedPrimaryToken?: string,
): NodeJS.ProcessEnv {
  const safeKeys = [
    'PATH',
    'Path',
    'PATHEXT',
    'SystemRoot',
    'SYSTEMROOT',
    'WINDIR',
    'ComSpec',
    'TEMP',
    'TMP',
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'LANG',
    'LC_ALL',
  ];
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'production' };
  for (const k of safeKeys) {
    if (process.env[k]) env[k] = process.env[k];
  }
  for (const v of envVars) {
    if (v.key && /^[A-Za-z_][A-Za-z0-9_]*$/.test(v.key)) {
      env[v.key] = v.value;
    }
  }
  if (!env['DISCORD_TOKEN'] && resolvedPrimaryToken) {
    env['DISCORD_TOKEN'] = resolvedPrimaryToken;
  }
  return env;
}

export interface StartSpec {
  command: string;
  args: string[];
  useShell: boolean;
  display: string;
}

function splitSimpleArgs(cmd: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        args.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current) args.push(current);
  return args;
}

function entryFileExists(cmd: string, botDir: string): boolean {
  const m = cmd.match(/([^\s'"]+\.(?:js|mjs|cjs|ts|py))/i);
  if (!m) return false;
  return fs.existsSync(path.join(botDir, m[1]));
}

export function autoDetectStartCommand(
  runtime: BotRuntime,
  rawStartCommand: string,
  botDir: string,
): { command: string; autoDetected: boolean; reason?: string } {
  const trimmed = (rawStartCommand || '').trim();

  // 1) If rawStartCommand is npm start / npm run <x> and package.json has that script & file exists, keep it
  const pkgPath = path.join(botDir, 'package.json');
  let pkgStartScript = '';
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        main?: string;
        scripts?: Record<string, string>;
      };
      if (typeof pkg.scripts?.start === 'string' && pkg.scripts.start.trim()) {
        pkgStartScript = pkg.scripts.start.trim();
      }
      if (/^npm(?:\.cmd)?\s+start$/i.test(trimmed) && pkgStartScript) {
        return { command: trimmed, autoDetected: false };
      }
      if (trimmed && entryFileExists(trimmed, botDir)) {
        return { command: trimmed, autoDetected: false };
      }
      if (pkgStartScript && !UNSAFE_CMD_CHARS.test(pkgStartScript)) {
        return {
          command: pkgStartScript,
          autoDetected: true,
          reason: `من package.json (scripts.start: ${pkgStartScript})`,
        };
      }
      if (typeof pkg.main === 'string' && pkg.main.trim() && fs.existsSync(path.join(botDir, pkg.main.trim()))) {
        const guessed = `node ${pkg.main.trim()}`;
        return {
          command: guessed,
          autoDetected: true,
          reason: `من package.json (main: ${pkg.main.trim()})`,
        };
      }
    } catch {
      // ignore invalid package.json
    }
  }

  if (trimmed && entryFileExists(trimmed, botDir)) {
    return { command: trimmed, autoDetected: false };
  }

  // 2) Check start.bat if uploaded
  const batPath = path.join(botDir, 'start.bat');
  if (fs.existsSync(batPath)) {
    try {
      const lines = fs.readFileSync(batPath, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        const clean = line.trim();
        if (/^(node|npm|python|python3|bun)\s+/i.test(clean) && !UNSAFE_CMD_CHARS.test(clean)) {
          return {
            command: clean,
            autoDetected: true,
            reason: `من ملف start.bat (${clean})`,
          };
        }
      }
    } catch {
      // ignore
    }
  }

  // 3) Fallback to common entry files
  const candidates =
    runtime === 'python312'
      ? ['main.py', 'bot.py', 'app.py', 'index.py']
      : runtime === 'bun1'
        ? ['index.ts', 'bot.ts', 'main.ts', 'index.js', 'bot.js']
        : ['index.js', 'bot.js', 'main.js', 'app.js', 'server.js', 'index.mjs'];

  for (const file of candidates) {
    if (fs.existsSync(path.join(botDir, file))) {
      const prefix = runtime === 'python312' ? 'python' : runtime === 'bun1' ? 'bun run' : 'node';
      const guessed = `${prefix} ${file}`;
      return {
        command: guessed,
        autoDetected: true,
        reason: `اكتشاف تلقائي لملف التشغيل (${file})`,
      };
    }
  }

  return { command: trimmed || (runtime === 'python312' ? 'python main.py' : 'node index.js'), autoDetected: false };
}

export function resolveStartSpec(
  runtime: BotRuntime,
  rawStartCommand: string,
  botDir: string,
): StartSpec {
  let cmd = (rawStartCommand || '').trim();
  if (!cmd) {
    cmd = runtime === 'python312' ? 'python main.py' : runtime === 'bun1' ? 'bun run index.ts' : 'node index.js';
  }
  if (UNSAFE_CMD_CHARS.test(cmd)) {
    throw new Error('أمر التشغيل يحتوي على رموز غير مسموح بها لأسباب أمنية.');
  }

  let tokens = splitSimpleArgs(cmd);
  if (tokens.length === 0) {
    throw new Error('أمر التشغيل فارغ.');
  }

  // Unwrap "npm start" or "npm run <script>" directly from package.json so PID tracking/killing works cleanly
  const first = tokens[0].toLowerCase();
  if ((first === 'npm' || first === 'npm.cmd') && tokens.length >= 2) {
    const scriptName = tokens[1] === 'start' ? 'start' : tokens[1] === 'run' && tokens[2] ? tokens[2] : null;
    if (scriptName) {
      const pkgPath = path.join(botDir, 'package.json');
      if (fs.existsSync(pkgPath)) {
        try {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { scripts?: Record<string, string> };
          const scriptBody = pkg.scripts?.[scriptName]?.trim();
          if (scriptBody && !UNSAFE_CMD_CHARS.test(scriptBody)) {
            cmd = scriptBody;
            tokens = splitSimpleArgs(scriptBody);
          }
        } catch {
          // Leave npm command as fallback
        }
      }
    }
  }

  const exeRaw = tokens[0].toLowerCase();
  const rest = tokens.slice(1);

  if (exeRaw === 'node' || exeRaw === 'node.exe') {
    return { command: process.execPath, args: rest, useShell: false, display: `node ${rest.join(' ')}` };
  }
  if (exeRaw === 'npm' || exeRaw === 'npm.cmd') {
    return {
      command: process.platform === 'win32' ? 'npm.cmd' : 'npm',
      args: rest,
      useShell: process.platform === 'win32',
      display: `npm ${rest.join(' ')}`,
    };
  }
  if (exeRaw === 'python' || exeRaw === 'python3' || exeRaw === 'py') {
    return {
      command: process.platform === 'win32' ? 'python' : 'python3',
      args: rest,
      useShell: false,
      display: `${exeRaw} ${rest.join(' ')}`,
    };
  }
  if (exeRaw === 'bun' || exeRaw === 'bun.exe') {
    return { command: 'bun', args: rest, useShell: false, display: `bun ${rest.join(' ')}` };
  }

  throw new Error(`الأمر "${tokens[0]}" غير مدعوم. استخدم node أو npm أو python أو bun.`);
}

export function getMissingNodeDependencies(botDir: string, runtime: BotRuntime): string[] {
  if (runtime === 'python312') return [];
  const pkgPath = path.join(botDir, 'package.json');
  if (!fs.existsSync(pkgPath)) return [];
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    const deps = Object.keys(pkg.dependencies || {});
    if (deps.length === 0) return [];
    const nmDir = path.join(botDir, 'node_modules');
    if (!fs.existsSync(nmDir)) return deps;
    return deps.filter((dep) => {
      const parts = dep.split('/');
      return !fs.existsSync(path.join(nmDir, ...parts));
    });
  } catch {
    return [];
  }
}

function killProcessTree(proc: ChildProcess | null, pid: number | null): Promise<void> {
  return new Promise((resolve) => {
    const targetPid = pid ?? proc?.pid ?? null;
    if (!targetPid) {
      resolve();
      return;
    }
    if (process.platform === 'win32') {
      const killer = spawn('taskkill', ['/T', '/F', '/PID', String(targetPid)], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.on('close', () => resolve());
      killer.on('error', () => {
        try {
          proc?.kill('SIGKILL');
        } catch {
          // ignore
        }
        resolve();
      });
    } else {
      try {
        process.kill(-targetPid, 'SIGTERM');
      } catch {
        try {
          proc?.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
      setTimeout(() => {
        try {
          process.kill(-targetPid, 'SIGKILL');
        } catch {
          // already exited
        }
        resolve();
      }, 600);
    }
  });
}

function pipeLines(
  stream: NodeJS.ReadableStream | null,
  level: LogLevel,
  onLine: (level: LogLevel, text: string) => void,
) {
  if (!stream) return;
  let buffer = '';
  stream.on('data', (chunk: Buffer | string) => {
    buffer += chunk.toString('utf8');
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed) {
        onLine(level, redactTextSecrets(trimmed).slice(0, 500));
      }
    }
  });
  stream.on('end', () => {
    const trimmed = buffer.trim();
    if (trimmed) {
      onLine(level, redactTextSecrets(trimmed).slice(0, 500));
    }
  });
}

export function getBotProcessInfo(botId: string): {
  running: boolean;
  installing: boolean;
  pid: number | null;
  startedAtMs: number | null;
  uptimeSeconds: number;
} {
  const entry = runningBots.get(botId);
  if (!entry) {
    return { running: false, installing: false, pid: null, startedAtMs: null, uptimeSeconds: 0 };
  }
  return {
    running: true,
    installing: entry.installing,
    pid: entry.pid,
    startedAtMs: entry.startedAtMs,
    uptimeSeconds: Math.max(0, Math.floor((Date.now() - entry.startedAtMs) / 1000)),
  };
}

export async function stopBotProcess(botId: string): Promise<boolean> {
  const entry = runningBots.get(botId);
  if (!entry) return false;
  entry.stopping = true;
  runningBots.delete(botId);
  await killProcessTree(entry.proc, entry.pid);
  return true;
}

export async function stopAllBotProcesses(): Promise<void> {
  const ids = Array.from(runningBots.keys());
  await Promise.all(ids.map((id) => stopBotProcess(id)));
}

export async function deleteBotWorkDir(botId: string): Promise<void> {
  await stopBotProcess(botId);
  try {
    const botDir = getBotWorkDir(botId);
    fs.rmSync(botDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup failures
  }
}

const SAFE_NPM_PACKAGE_REGEX = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/i;

export function isValidNpmPackageName(name: string): boolean {
  return Boolean(name && name.length <= 120 && SAFE_NPM_PACKAGE_REGEX.test(name.trim()));
}

export function isSafeStartCommand(cmd: string): boolean {
  const trimmed = (cmd || '').trim();
  if (!trimmed || trimmed.length > 140) return false;
  if (UNSAFE_CMD_CHARS.test(trimmed)) return false;
  return /^(node|npm|python|python3|py|bun)(\.cmd|\.exe)?\s+/i.test(trimmed);
}

export function extractMissingModuleName(stderrText: string): string | null {
  const regex = /Cannot find (?:module|package) ['"]([^'"]+)['"]/i;
  const m = stderrText.match(regex);
  if (!m) return null;
  const pkg = m[1].trim();
  if (!pkg || pkg.startsWith('.') || pkg.startsWith('/') || pkg.includes('\\') || pkg.includes('node:')) {
    return null;
  }
  const parts = pkg.split('/');
  const rootName = pkg.startsWith('@') && parts.length >= 2 ? `${parts[0]}/${parts[1]}` : parts[0];
  if (!isValidNpmPackageName(rootName)) {
    return null;
  }
  return rootName;
}

export function detectInstallFailureAction(
  outputText: string,
  stage: 'normal' | 'ignore_scripts' | 'force',
  botDir: string,
): PendingBotAction | null {
  const text = outputText || '';
  const isYtDlp = /@distube\/yt-dlp|yt-dlp[\\/]+script[\\/]+download\.js/i.test(text);
  const isPostinstallCrash =
    isYtDlp ||
    /script[\\/]+download\.js|postinstall|node-gyp|msbuild|ffmpeg-static|@discordjs\/opus|sodium-native|prebuild-install|gyp ERR!|command failed/i.test(
      text,
    );
  const isEresolve = /ERESOLVE|unable to resolve dependency tree|peer dep/i.test(text);

  if (stage === 'normal') {
    if (isPostinstallCrash || !isEresolve) {
      const problemAr = isYtDlp
        ? 'فشل سكربت التحميل التلقائي الخاص بحزمة @distube/yt-dlp أثناء تثبيت المكتبات.'
        : isPostinstallCrash
          ? 'فشل سكربت ما بعد التثبيت (postinstall / native build) لإحدى المكتبات على الخادم.'
          : 'فشل أمر npm install الافتراضي بسبب خطأ أثناء تجهيز إحدى الحزم أو توافقها مع إصدار Node.js.';
      const reasonAr = isYtDlp
        ? `السكربت الخارجي داخل @distube/yt-dlp تعطل على بيئة الخادم (${process.platform} / Node ${process.version}). تخطي السكربتات عبر --ignore-scripts يثبت جميع المكتبات بنجاح بدون تعديل كود البوت.`
        : 'تشغيل التثبيت بخيار --ignore-scripts يمنع تشغيل السكربتات الفرعية المتعطلة ويثبت ملفات المكتبات الأساسية بأمان.';

      return {
        id: crypto.randomUUID(),
        type: 'npm_install_ignore_scripts',
        source: 'auto_detector',
        titleAr: 'إعادة تثبيت المكتبات مع تخطي السكربتات المتعطلة',
        problemAr,
        reasonAr,
        commandPreview: 'npm install --no-audit --no-fund --legacy-peer-deps --ignore-scripts',
        whatWillHappenAr: [
          'سيتم تشغيل أمر npm install داخل مجلد البوت فقط بدون لمس ملفاتك البرمجية أو التوكنات.',
          'سيتم تخطي سكربتات ما بعد التثبيت المتعطلة (مثل تحميل yt-dlp التلقائي أو بناء حزم native).',
          'لن يتم حذف أي ملفات أو بيانات في project/config.json.',
          'بعد اكتمال التثبيت بنجاح سيقوم النظام بمحاولة تشغيل البوت تلقائياً وعرض السجلات المباشرة.',
        ],
        riskLevel: 'low',
        riskNoteAr:
          'منخفضة — قد تحتاج لاحقاً لوجود yt-dlp.exe أو ffmpeg جاهزاً على السيرفر فقط إذا كان البوت يطلبه لتشغيل الصوت.',
        payload: {},
        botWorkDir: botDir,
        createdAtMs: Date.now(),
      };
    }
  }

  if (stage === 'normal' || stage === 'ignore_scripts') {
    return {
      id: crypto.randomUUID(),
      type: 'npm_install_force',
      source: 'auto_detector',
      titleAr: 'تجاوز تعارض إصدارات الحزم (--force --ignore-scripts)',
      problemAr: 'يوجد تعارض بين إصدارات المكتبات (ERESOLVE) منع إكمال التثبيت بالطريقة العادية.',
      reasonAr: 'استخدام --force مع --ignore-scripts يجبر npm على إكمال تثبيت جميع الحزم المطلوبة دون توقف عند تحذيرات التوافق.',
      commandPreview: 'npm install --no-audit --no-fund --force --ignore-scripts',
      whatWillHappenAr: [
        'سيتم فرض تثبيت المكتبات الموجودة في package.json داخل مجلد البوت فقط.',
        'سيتم تخطي سكربتات ما بعد التثبيت المتعطلة وتجاوز تعارضات peerDependencies.',
        'ملفات الكود والتوكنات (config.json / .env) لن تتأثر نهائياً.',
        'بعد النجاح سيتم تشغيل البوت تلقائياً للتحقق من عمله.',
      ],
      riskLevel: 'medium',
      riskNoteAr: 'متوسطة — قد يتم تثبيت إصدارات غير متطابقة جزئياً لبعض المكتبات الفرعية، لذا يفضّل اختبار البوت بعد التشغيل.',
      payload: {},
      botWorkDir: botDir,
      createdAtMs: Date.now(),
    };
  }

  return null;
}

export function detectRuntimeBinaryAction(
  outputText: string,
  botDir: string,
): PendingBotAction | null {
  const text = outputText || '';
  if (/ffmpeg is not installed|ffmpeg-static[\\/]+ffmpeg(?:\.exe)?|cannot find ffmpeg|ENOENT.*ffmpeg/i.test(text)) {
    const cmd = 'npm rebuild ffmpeg-static';
    return {
      id: crypto.randomUUID(),
      type: 'run_shell_command',
      source: 'auto_detector',
      titleAr: 'تحميل ملف ffmpeg.exe الناقص لتشغيل الصوتيات',
      problemAr: 'ملف ffmpeg.exe غير موجود داخل node_modules/ffmpeg-static (تم تخطيه سابقاً عند استخدام --ignore-scripts).',
      reasonAr: 'تشغيل `npm rebuild ffmpeg-static` يعيد تحميل ملف ffmpeg.exe الرسمي فقط بدون إعادة تثبيت باقي المكتبات وبدون لمس كود البوت.',
      commandPreview: cmd,
      whatWillHappenAr: [
        'سيتم تشغيل `npm rebuild ffmpeg-static` داخل مجلد البوت فقط.',
        'سيتم تنزيل ملف ffmpeg.exe إلى المسار node_modules/ffmpeg-static/ffmpeg.exe.',
        'لن يتم تعديل أو حذف ملفات البوت أو التوكنات.',
        'بعدها ستعمل أوامر الصوت (!شغل / تشغيل الأغاني) فوراً.',
      ],
      riskLevel: 'low',
      riskNoteAr: 'منخفضة — يحمل ملف ffmpeg الرسمي فقط داخل مجلد البوت.',
      payload: { shellCommand: cmd },
      botWorkDir: botDir,
      createdAtMs: Date.now(),
    };
  }
  if (/yt-dlp(?:\.exe)?.*(?:ENOENT|not found|missing|failed)|spawn.*yt-dlp/i.test(text)) {
    const hasFixScript = fs.existsSync(path.join(botDir, 'fix-ytdlp.js'));
    const cmd = hasFixScript ? 'node fix-ytdlp.js' : 'npm rebuild @distube/yt-dlp';
    return {
      id: crypto.randomUUID(),
      type: 'run_shell_command',
      source: 'auto_detector',
      titleAr: hasFixScript ? 'تشغيل سكربت fix-ytdlp.js لإصلاح yt-dlp' : 'إعادة تحميل أداة yt-dlp',
      problemAr: 'أداة yt-dlp المطلوبة لجلب الصوتيات غير متوفرة أو تعذر تشغيلها.',
      reasonAr: hasFixScript
        ? 'المشروع يحتوي بالفعل على سكربت fix-ytdlp.js لإصلاح وتحميل yt-dlp تلقائياً.'
        : 'إعادة بناء حزمة @distube/yt-dlp تقوم بتحميل الملف التنفيذي المطلوب.',
      commandPreview: cmd,
      whatWillHappenAr: [
        `سيتم تشغيل الأمر \`${cmd}\` داخل مجلد البوت فقط.`,
        'لن يتم تعديل ملفات التوكنات أو الإعدادات.',
        'بعد الاكتمال يمكنك تجربة تشغيل الصوت في ديسكورد.',
      ],
      riskLevel: 'low',
      riskNoteAr: 'منخفضة — يصلح أداة الصوت فقط داخل مجلد البوت.',
      payload: { shellCommand: cmd },
      botWorkDir: botDir,
      createdAtMs: Date.now(),
    };
  }
  return null;
}

export function detectCrashRecoveryAction(
  stderrText: string,
  runtime: BotRuntime,
  botDir: string,
): PendingBotAction | null {
  const binaryAction = detectRuntimeBinaryAction(stderrText, botDir);
  if (binaryAction) return binaryAction;
  if (runtime === 'python312') return null;
  const missingPkg = extractMissingModuleName(stderrText);
  if (!missingPkg) return null;

  return {
    id: crypto.randomUUID(),
    type: 'install_missing_package',
    source: 'auto_detector',
    titleAr: `تثبيت المكتبة الناقصة: ${missingPkg}`,
    problemAr: `توقف البوت لأن المكتبة "${missingPkg}" غير موجودة داخل node_modules في مجلد البوت على الخادم.`,
    reasonAr: 'إعادة التشغيل لن تنجح حتى تتوفر هذه الحزمة في مجلد التشغيل الفعلي للبوت.',
    commandPreview: `npm install ${missingPkg} --no-audit --no-fund --legacy-peer-deps --ignore-scripts`,
    whatWillHappenAr: [
      `سيتم تثبيت الحزمة "${missingPkg}" فقط داخل مجلد node_modules الخاص بهذا البوت.`,
      'سيتم استخدام --ignore-scripts لمنع فشل سكربتات ما بعد التثبيت المتعطلة.',
      'لن يتم تعديل أو حذف أي ملفات أو توكنات داخل المشروع.',
      'بعد اكتمال التثبيت سيتم إعادة تشغيل البوت تلقائياً.',
    ],
    riskLevel: 'low',
    riskNoteAr: 'منخفضة — إضافة مكتبة مفقودة فقط داخل مجلد البوت المعزول.',
    payload: { targetPackage: missingPkg },
    botWorkDir: botDir,
    createdAtMs: Date.now(),
  };
}

function runNpmOnce(params: {
  entry: RunningBotEntry;
  botId: string;
  botDir: string;
  env: NodeJS.ProcessEnv;
  args: string[];
  label: string;
  onLog: (level: LogLevel, message: string) => void;
  onDone: (code: number | null, outputText: string) => void;
}) {
  const { entry, botId, botDir, env, args, label, onLog, onDone } = params;
  if (entry.stopping || runningBots.get(botId) !== entry) return;
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  entry.installing = true;
  onLog('system', label);
  let captured = '';
  const installer = spawn(npmCmd, args, {
    cwd: botDir,
    env,
    shell: process.platform === 'win32',
    detached: process.platform !== 'win32',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  entry.proc = installer;
  entry.pid = installer.pid ?? null;
  pipeLines(installer.stdout, 'info', (lvl, msg) => {
    captured += `\n${msg}`;
    if (captured.length > 10000) captured = captured.slice(-10000);
    onLog(lvl, msg);
  });
  pipeLines(installer.stderr, 'warn', (lvl, msg) => {
    captured += `\n${msg}`;
    if (captured.length > 10000) captured = captured.slice(-10000);
    onLog(lvl, msg);
  });
  installer.on('error', (err) => {
    captured += `\n${err.message}`;
    onLog('error', `[NPM ERROR] تعذر تشغيل npm: ${err.message}`);
  });
  installer.on('close', (code) => {
    onDone(code, captured);
  });
}

function attachAndLaunchActualBot(params: {
  entry: RunningBotEntry;
  bot: DiscordBotDoc;
  botDir: string;
  spec: StartSpec;
  env: NodeJS.ProcessEnv;
  onLog: (level: LogLevel, message: string) => void;
  onExit: (code: number | null, signal: NodeJS.Signals | null, wasManualStop: boolean) => void;
  onNeedsAction?: (action: PendingBotAction) => void;
}) {
  const { entry, bot, botDir, spec, env, onLog, onExit, onNeedsAction } = params;
  if (entry.stopping || runningBots.get(bot.id) !== entry) return;
  entry.installing = false;
  entry.startedAtMs = Date.now();
  onLog('system', `[LAUNCH] تشغيل الأمر الفعلي: ${spec.display}`);

  let child: ChildProcess;
  try {
    child = spawn(spec.command, spec.args, {
      cwd: botDir,
      env,
      shell: spec.useShell,
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    runningBots.delete(bot.id);
    const msg = err instanceof Error ? err.message : 'فشل تشغيل العملية.';
    onLog('error', `[LAUNCH ERROR] ${msg}`);
    onExit(1, null, false);
    return;
  }

  entry.proc = child;
  entry.pid = child.pid ?? null;

  let recentStderr = '';
  let binaryWarned = false;
  const checkLiveBinaryIssue = (msg: string) => {
    if (binaryWarned || !onNeedsAction) return;
    if (/ffmpeg is not installed|ffmpeg-static[\\/]+ffmpeg|ENOENT.*(?:ffmpeg|yt-dlp)/i.test(msg)) {
      const proposal = detectRuntimeBinaryAction(msg, botDir);
      if (proposal) {
        binaryWarned = true;
        onLog(
          'system',
          `[APPROVAL NEEDED] تم رصد مشكلة أثناء التشغيل (${proposal.titleAr}) — لن يُنفذ قبل موافقتك.`,
        );
        onNeedsAction(proposal);
      }
    }
  };
  pipeLines(child.stdout, 'info', (lvl, msg) => {
    onLog(lvl, msg);
    checkLiveBinaryIssue(msg);
  });
  pipeLines(child.stderr, 'error', (lvl, msg) => {
    recentStderr += `\n${msg}`;
    if (recentStderr.length > 8000) recentStderr = recentStderr.slice(-8000);
    onLog(lvl, msg);
    checkLiveBinaryIssue(msg);
  });

  child.on('error', (err) => {
    onLog('error', `[PROCESS ERROR] ${redactTextSecrets(err.message)}`);
  });

  child.on('close', (code, signal) => {
    const isStaleRun = latestRunIds.get(bot.id) !== entry.runId;
    if (isStaleRun) {
      // A newer process already replaced this run (restart race) — NEVER overwrite live status!
      if (runningBots.get(bot.id) === entry) {
        runningBots.delete(bot.id);
      }
      return;
    }
    const wasManual = entry.stopping;
    if (!wasManual && code !== 0) {
      const proposal = detectCrashRecoveryAction(recentStderr, bot.runtime, botDir);
      if (proposal && onNeedsAction) {
        onLog(
          'system',
          `[APPROVAL NEEDED] تم اكتشاف الحل (${proposal.titleAr}) — لن يُنفذ أي أمر قبل موافقتك من اللوحة.`,
        );
        onNeedsAction(proposal);
      }
    }
    if (runningBots.get(bot.id) === entry) {
      runningBots.delete(bot.id);
    }
    onExit(code, signal, wasManual);
  });
}

export interface StartBotProcessParams {
  bot: DiscordBotDoc;
  files: BotFileDoc[];
  envVars: BotEnvVarDoc[];
  resolvedPrimaryToken?: string;
  onLog: (level: LogLevel, message: string) => void;
  onExit: (code: number | null, signal: NodeJS.Signals | null, wasManualStop: boolean) => void;
  onNeedsAction?: (action: PendingBotAction) => void;
}

export async function startBotProcess(params: StartBotProcessParams): Promise<{
  pid: number | null;
  botDir: string;
  startedDisplay: string;
}> {
  if (process.env['DISABLE_BOT_RUNNER'] === 'true') {
    throw new Error('تشغيل العمليات الحقيقية معطّل في هذه البيئة (DISABLE_BOT_RUNNER=true).');
  }

  const { bot, files, envVars, resolvedPrimaryToken, onLog, onExit, onNeedsAction } = params;

  // Assign new runId BEFORE stopping old process so old onExit sees isStaleRun=true and won't flip status offline!
  const runId = crypto.randomUUID();
  latestRunIds.set(bot.id, runId);

  await stopBotProcess(bot.id);

  // If another start/stop happened while waiting for stopBotProcess, abort this obsolete launch
  if (latestRunIds.get(bot.id) !== runId) {
    return { pid: null, botDir: getBotWorkDir(bot.id), startedDisplay: '' };
  }

  const { botDir, writtenCount } = materializeBotFiles(bot.id, files, envVars);
  const detected = autoDetectStartCommand(bot.runtime, bot.startCommand, botDir);
  if (detected.autoDetected && detected.reason) {
    onLog('system', `[AUTO-START] تم تحديد طريقة التشغيل تلقائياً: ${detected.reason}`);
  }
  const spec = resolveStartSpec(bot.runtime, detected.command, botDir);
  const env = buildIsolatedBotEnv(envVars, resolvedPrimaryToken);
  env['PYTHONIOENCODING'] = 'utf-8';

  onLog('system', `[RUNNER] تم تجهيز ${writtenCount} ملف في مجلد البوت.`);

  const entry: RunningBotEntry = {
    botId: bot.id,
    runId,
    proc: null,
    pid: null,
    startedAtMs: Date.now(),
    stopping: false,
    installing: false,
  };
  runningBots.set(bot.id, entry);

  const missingDeps = getMissingNodeDependencies(botDir, bot.runtime);
  if (missingDeps.length > 0) {
    onLog(
      'system',
      `[NPM] تم رصد مكتبات غير متوفرة في مجلد التشغيل على السيرفر (${missingDeps.slice(0, 6).join('، ')}${missingDeps.length > 6 ? '...' : ''}) — جاري التحضير لأول مرة...`,
    );
    runNpmOnce({
      entry,
      botId: bot.id,
      botDir,
      env,
      args: ['install', '--no-audit', '--no-fund', '--legacy-peer-deps'],
      label: '[NPM] جاري تشغيل: npm install --no-audit --no-fund --legacy-peer-deps',
      onLog,
      onDone: (code, outText) => {
        if (latestRunIds.get(bot.id) !== entry.runId) {
          if (runningBots.get(bot.id) === entry) runningBots.delete(bot.id);
          return;
        }
        if (entry.stopping || runningBots.get(bot.id) !== entry) {
          onExit(code, null, true);
          return;
        }
        if (code === 0) {
          onLog('system', '[NPM] تم تثبيت الحزم بنجاح — جاري تشغيل البوت الآن...');
          attachAndLaunchActualBot({ entry, bot, botDir, spec, env, onLog, onExit, onNeedsAction });
          return;
        }
        const proposal = detectInstallFailureAction(outText, 'normal', botDir);
        if (proposal && onNeedsAction) {
          onLog(
            'system',
            `[APPROVAL NEEDED] توقف التثبيت (exit code ${code}). تم تجهيز حل مقترح بانتظار موافقتك قبل تنفيذ أي أمر.`,
          );
          onNeedsAction(proposal);
        } else {
          onLog('error', `[NPM ERROR] فشل تثبيت الحزم (exit code ${code}).`);
        }
        runningBots.delete(bot.id);
        onExit(code, null, false);
      },
    });
  } else {
    attachAndLaunchActualBot({ entry, bot, botDir, spec, env, onLog, onExit, onNeedsAction });
  }

  return {
    pid: entry.pid,
    botDir,
    startedDisplay: spec.display,
  };
}

export async function runApprovedBotAction(params: {
  action: PendingBotAction;
  bot: DiscordBotDoc;
  files: BotFileDoc[];
  envVars: BotEnvVarDoc[];
  resolvedPrimaryToken?: string;
  onLog: (level: LogLevel, message: string) => void;
  onExit: (code: number | null, signal: NodeJS.Signals | null, wasManualStop: boolean) => void;
  onNeedsAction?: (action: PendingBotAction) => void;
}): Promise<{ botDir: string; commandDisplay: string }> {
  if (process.env['DISABLE_BOT_RUNNER'] === 'true') {
    throw new Error('تشغيل العمليات الحقيقية معطّل في هذه البيئة (DISABLE_BOT_RUNNER=true).');
  }

  const { action, bot, files, envVars, resolvedPrimaryToken, onLog, onExit, onNeedsAction } = params;
  const runId = crypto.randomUUID();
  latestRunIds.set(bot.id, runId);
  await stopBotProcess(bot.id);
  if (latestRunIds.get(bot.id) !== runId) {
    return { botDir: getBotWorkDir(bot.id), commandDisplay: '' };
  }

  const { botDir } = materializeBotFiles(bot.id, files, envVars);
  const detected = autoDetectStartCommand(bot.runtime, bot.startCommand, botDir);
  const spec = resolveStartSpec(bot.runtime, detected.command, botDir);
  const env = buildIsolatedBotEnv(envVars, resolvedPrimaryToken);
  env['PYTHONIOENCODING'] = 'utf-8';

  let npmArgs: string[];
  let stage: 'ignore_scripts' | 'force' = 'ignore_scripts';
  let commandDisplay: string;

  if (action.type === 'npm_install_ignore_scripts') {
    npmArgs = ['install', '--no-audit', '--no-fund', '--legacy-peer-deps', '--ignore-scripts'];
    stage = 'ignore_scripts';
    commandDisplay = 'npm install --no-audit --no-fund --legacy-peer-deps --ignore-scripts';
  } else if (action.type === 'npm_install_force') {
    npmArgs = ['install', '--no-audit', '--no-fund', '--force', '--ignore-scripts'];
    stage = 'force';
    commandDisplay = 'npm install --no-audit --no-fund --force --ignore-scripts';
  } else if (action.type === 'install_missing_package') {
    const pkg = action.payload.targetPackage?.trim() || '';
    if (!isValidNpmPackageName(pkg)) {
      throw new Error('اسم الحزمة المقترحة غير صالح لأسباب أمنية.');
    }
    npmArgs = ['install', pkg, '--no-audit', '--no-fund', '--legacy-peer-deps', '--ignore-scripts'];
    stage = 'ignore_scripts';
    commandDisplay = `npm install ${pkg} --no-audit --no-fund --legacy-peer-deps --ignore-scripts`;
  } else {
    throw new Error('نوع الإجراء غير مدعوم للتنفيذ عبر npm.');
  }

  const entry: RunningBotEntry = {
    botId: bot.id,
    runId,
    proc: null,
    pid: null,
    startedAtMs: Date.now(),
    stopping: false,
    installing: true,
  };
  runningBots.set(bot.id, entry);

  runNpmOnce({
    entry,
    botId: bot.id,
    botDir,
    env,
    args: npmArgs,
    label: `[APPROVED RUN] جاري تنفيذ الأمر بعد موافقتك: ${commandDisplay}`,
    onLog,
    onDone: (code, outText) => {
      if (latestRunIds.get(bot.id) !== entry.runId) {
        if (runningBots.get(bot.id) === entry) runningBots.delete(bot.id);
        return;
      }
      if (entry.stopping || runningBots.get(bot.id) !== entry) {
        onExit(code, null, true);
        return;
      }
      if (code === 0) {
        onLog('system', '[APPROVED OK] تم تنفيذ الإجراء بنجاح! جاري تشغيل البوت الآن...');
        if (/yt-dlp/i.test(outText) && fs.existsSync(path.join(botDir, 'fix-ytdlp.js'))) {
          onLog('system', '[AUTO-HINT] تم العثور على ملف fix-ytdlp.js داخل المشروع — إذا احتاج الصوت لإصلاح يمكنك تشغيله لاحقاً.');
        }
        attachAndLaunchActualBot({ entry, bot, botDir, spec, env, onLog, onExit, onNeedsAction });
        return;
      }
      const nextProposal =
        stage === 'ignore_scripts' ? detectInstallFailureAction(outText, 'ignore_scripts', botDir) : null;
      if (nextProposal && onNeedsAction) {
        onLog(
          'system',
          `[APPROVAL NEEDED] فشل الأمر (exit code ${code}). تم تجهيز خيار بديل بانتظار موافقتك.`,
        );
        onNeedsAction(nextProposal);
      } else {
        onLog('error', `[APPROVED ERROR] تعذر إكمال الأمر (exit code ${code}).`);
      }
      runningBots.delete(bot.id);
      onExit(code, null, false);
    },
  });

  return { botDir, commandDisplay };
}

const SAFE_SHELL_ALLOWED_HEADS = new Set([
  'npm',
  'npm.cmd',
  'npx',
  'npx.cmd',
  'node',
  'node.exe',
  'python',
  'python3',
  'py',
  'pip',
  'pip3',
  'bun',
  'dir',
  'ls',
  'type',
  'cat',
  'pwd',
  'cd',
  'findstr',
  'where',
  'which',
  'echo',
]);

const FORBIDDEN_SHELL_PATTERNS = [
  /[;&|`$<>]/,
  /\r|\n/,
  /\.\.[/\\]/,
  /(?:^|\s)(?:rm|del|erase|rmdir|rd|format|diskpart|shutdown|reboot|reg|netsh|sc|taskkill|kill|icacls|chmod|chown|curl|wget|powershell|pwsh|cmd\.exe|bash|sh)(?:\s|$)/i,
  /[a-zA-Z]:\\/,
];

export function isSafeBotShellCommand(rawCommand: string): { ok: boolean; reason?: string } {
  const trimmed = (rawCommand || '').trim();
  if (!trimmed) return { ok: false, reason: 'الأمر فارغ.' };
  if (trimmed.length > 260) return { ok: false, reason: 'الأمر أطول من الحد المسموح.' };
  for (const pattern of FORBIDDEN_SHELL_PATTERNS) {
    if (pattern.test(trimmed)) {
      return { ok: false, reason: 'الأمر يحتوي على رموز أو تعليمات غير مسموح بها خارج مجلد البوت.' };
    }
  }
  const tokens = splitSimpleArgs(trimmed);
  if (tokens.length === 0) return { ok: false, reason: 'الأمر غير صالح.' };
  const head = tokens[0].toLowerCase();
  if (!SAFE_SHELL_ALLOWED_HEADS.has(head)) {
    return {
      ok: false,
      reason: `الأمر "${tokens[0]}" غير مسموح. الأوامر المدعومة: npm / npx / node / python / pip / bun / dir / ls / type / cat.`,
    };
  }
  return { ok: true };
}

export function getBotDirectorySummary(botDir: string, runtime: BotRuntime): string {
  if (!fs.existsSync(botDir)) {
    return `Bot folder does not exist yet on disk (${botDir}). It will be created automatically when started.`;
  }
  try {
    const entries = fs.readdirSync(botDir, { withFileTypes: true });
    const topItems = entries
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
      .slice(0, 40);
    const hasNodeModules = fs.existsSync(path.join(botDir, 'node_modules'));
    let nmCount = 0;
    if (hasNodeModules) {
      try {
        nmCount = fs.readdirSync(path.join(botDir, 'node_modules')).filter((x) => !x.startsWith('.')).length;
      } catch {
        nmCount = 0;
      }
    }
    const missing = getMissingNodeDependencies(botDir, runtime);
    return [
      `Disk Path: ${botDir}`,
      `Top-level items on disk (${topItems.length}): ${topItems.join(', ') || '(empty)'}`,
      `node_modules present: ${hasNodeModules ? `YES (${nmCount} entries)` : 'NO'}`,
      runtime !== 'python312'
        ? `Missing package.json dependencies on disk: ${missing.length > 0 ? missing.join(', ') : 'NONE (all installed!)'}`
        : 'Runtime is Python (uses requirements.txt / pip).',
    ].join('\n');
  } catch {
    return `Unable to read disk folder: ${botDir}`;
  }
}

export async function runApprovedShellCommand(params: {
  botId: string;
  shellCommand: string;
  files: BotFileDoc[];
  envVars: BotEnvVarDoc[];
  resolvedPrimaryToken?: string;
  onLog: (level: LogLevel, message: string) => void;
  timeoutMs?: number;
}): Promise<{ exitCode: number | null; output: string; botDir: string }> {
  const check = isSafeBotShellCommand(params.shellCommand);
  if (!check.ok) {
    throw new Error(check.reason || 'الأمر غير مسموح به لأسباب أمنية.');
  }

  const { botDir } = materializeBotFiles(params.botId, params.files, params.envVars);
  const env = buildIsolatedBotEnv(params.envVars, params.resolvedPrimaryToken);
  env['PYTHONIOENCODING'] = 'utf-8';

  const tokens = splitSimpleArgs(params.shellCommand.trim());
  let exe = tokens[0];
  let args = tokens.slice(1);
  let useShell = false;

  const lowerExe = exe.toLowerCase();
  if (lowerExe === 'node' || lowerExe === 'node.exe') {
    exe = process.execPath;
  } else if (lowerExe === 'npm' || lowerExe === 'npm.cmd' || lowerExe === 'npx' || lowerExe === 'npx.cmd') {
    exe = process.platform === 'win32' ? `${lowerExe.replace(/\.cmd$/, '')}.cmd` : lowerExe.replace(/\.cmd$/, '');
    useShell = process.platform === 'win32';
  } else if (lowerExe === 'python' || lowerExe === 'python3' || lowerExe === 'py') {
    exe = process.platform === 'win32' ? 'python' : 'python3';
  } else if (lowerExe === 'pip' || lowerExe === 'pip3') {
    exe = process.platform === 'win32' ? 'python' : 'python3';
    args = ['-m', 'pip', ...args];
  } else if (
    lowerExe === 'dir' ||
    lowerExe === 'type' ||
    lowerExe === 'where' ||
    lowerExe === 'echo'
  ) {
    useShell = true;
  } else if (lowerExe === 'ls' || lowerExe === 'cat' || lowerExe === 'pwd' || lowerExe === 'which') {
    useShell = process.platform !== 'win32';
  }

  params.onLog('system', `[AI CMD] تشغيل داخل مجلد البوت: ${params.shellCommand}`);

  return new Promise((resolve, reject) => {
    let output = '';
    let finished = false;
    const timeoutMs = params.timeoutMs ?? 120_000;

    let child: ChildProcess;
    try {
      child = spawn(exe, args, {
        cwd: botDir,
        env,
        shell: useShell,
        detached: process.platform !== 'win32',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      reject(err instanceof Error ? err : new Error('تعذر تشغيل الأمر على الخادم.'));
      return;
    }

    const append = (lvl: LogLevel, line: string) => {
      const safe = redactTextSecrets(line);
      output += (output ? '\n' : '') + safe;
      if (output.length > 8000) output = output.slice(-8000);
      params.onLog(lvl, safe);
    };

    pipeLines(child.stdout, 'info', append);
    pipeLines(child.stderr, 'warn', append);

    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      void killProcessTree(child, child.pid ?? null);
      append('error', `[AI CMD TIMEOUT] انتهت مهلة تنفيذ الأمر (${Math.round(timeoutMs / 1000)} ثانية).`);
      resolve({ exitCode: 124, output, botDir });
    }, timeoutMs);

    child.on('error', (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      append('error', `[AI CMD ERROR] ${err.message}`);
      resolve({ exitCode: 1, output, botDir });
    });

    child.on('close', (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      params.onLog('system', `[AI CMD DONE] انتهى الأمر (exit code: ${code ?? 'unknown'}).`);
      resolve({ exitCode: code, output, botDir });
    });
  });
}
