import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { BotEnvVarDoc, BotFileDoc, BotRuntime, DiscordBotDoc, LogLevel } from '../src/types/hosting.ts';
import { redactTextSecrets } from './tokenScanner.ts';

const BOTS_ROOT = path.resolve(process.cwd(), 'data', 'bots');
const UNSAFE_CMD_CHARS = /[;&|`$<>()\r\n]/;

interface RunningBotEntry {
  botId: string;
  proc: ChildProcess | null;
  pid: number | null;
  startedAtMs: number;
  stopping: boolean;
  installing: boolean;
}

const runningBots = new Map<string, RunningBotEntry>();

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

function getMissingNodeDependencies(botDir: string, runtime: BotRuntime): string[] {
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
    return deps.filter((dep) => !fs.existsSync(path.join(nmDir, dep)));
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

export function extractMissingModuleName(stderrText: string): string | null {
  const regex = /Cannot find (?:module|package) ['"]([^'"]+)['"]/i;
  const m = stderrText.match(regex);
  if (!m) return null;
  const pkg = m[1].trim();
  if (!pkg || pkg.startsWith('.') || pkg.startsWith('/') || pkg.includes('\\') || pkg.includes('node:')) {
    return null;
  }
  // Keep only package root name (e.g., "@scope/pkg/sub" -> "@scope/pkg", "lodash/fp" -> "lodash")
  const parts = pkg.split('/');
  const rootName = pkg.startsWith('@') && parts.length >= 2 ? `${parts[0]}/${parts[1]}` : parts[0];
  if (!/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/i.test(rootName)) {
    return null;
  }
  return rootName;
}

export interface StartBotProcessParams {
  bot: DiscordBotDoc;
  files: BotFileDoc[];
  envVars: BotEnvVarDoc[];
  resolvedPrimaryToken?: string;
  onLog: (level: LogLevel, message: string) => void;
  onExit: (code: number | null, signal: NodeJS.Signals | null, wasManualStop: boolean) => void;
}

export async function startBotProcess(params: StartBotProcessParams): Promise<{
  pid: number | null;
  botDir: string;
  startedDisplay: string;
}> {
  if (process.env['DISABLE_BOT_RUNNER'] === 'true') {
    throw new Error('تشغيل العمليات الحقيقية معطّل في هذه البيئة (DISABLE_BOT_RUNNER=true).');
  }

  const { bot, files, envVars, resolvedPrimaryToken, onLog, onExit } = params;

  await stopBotProcess(bot.id);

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
    proc: null,
    pid: null,
    startedAtMs: Date.now(),
    stopping: false,
    installing: false,
  };
  runningBots.set(bot.id, entry);

  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  let autoFixAttempts = 0;
  const MAX_AUTO_FIX_ATTEMPTS = 2;

  const runNpmCommand = (
    args: string[],
    label: string,
    onDone: (code: number | null, outputText: string) => void,
  ) => {
    if (entry.stopping || runningBots.get(bot.id) !== entry) return;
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
      if (captured.length > 8000) captured = captured.slice(-8000);
      onLog(lvl, msg);
    });
    pipeLines(installer.stderr, 'warn', (lvl, msg) => {
      captured += `\n${msg}`;
      if (captured.length > 8000) captured = captured.slice(-8000);
      onLog(lvl, msg);
    });
    installer.on('error', (err) => {
      captured += `\n${err.message}`;
      onLog('error', `[NPM ERROR] تعذر تشغيل npm: ${err.message}`);
    });
    installer.on('close', (code) => {
      onDone(code, captured);
    });
  };

  const launchActualBot = () => {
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
    pipeLines(child.stdout, 'info', onLog);
    pipeLines(child.stderr, 'error', (lvl, msg) => {
      recentStderr += `\n${msg}`;
      if (recentStderr.length > 6000) recentStderr = recentStderr.slice(-6000);
      onLog(lvl, msg);
    });

    child.on('error', (err) => {
      onLog('error', `[PROCESS ERROR] ${redactTextSecrets(err.message)}`);
    });

    child.on('close', (code, signal) => {
      const wasManual = entry.stopping;
      if (!wasManual && code !== 0 && bot.runtime !== 'python312' && autoFixAttempts < MAX_AUTO_FIX_ATTEMPTS) {
        const missingPkg = extractMissingModuleName(recentStderr);
        if (missingPkg) {
          autoFixAttempts++;
          runNpmCommand(
            ['install', missingPkg, '--no-audit', '--no-fund', '--legacy-peer-deps', '--ignore-scripts'],
            `[AUTO-FIX] اكتشفت حزمة ناقصة (${missingPkg}) — جاري تثبيتها تلقائياً وإعادة التشغيل (${autoFixAttempts}/${MAX_AUTO_FIX_ATTEMPTS})...`,
            (installCode) => {
              if (entry.stopping || runningBots.get(bot.id) !== entry) {
                onExit(installCode, null, true);
                return;
              }
              if (installCode === 0) {
                onLog('system', `[AUTO-FIX] تم تثبيت ${missingPkg} بنجاح — إعادة تشغيل البوت الآن...`);
                launchActualBot();
              } else {
                runningBots.delete(bot.id);
                onLog('error', `[AUTO-FIX] تعذر تثبيت الحزمة الناقصة ${missingPkg}.`);
                onExit(code, signal, false);
              }
            },
          );
          return;
        }
      }

      if (runningBots.get(bot.id) === entry) {
        runningBots.delete(bot.id);
      }
      onExit(code, signal, wasManual);
    });
  };

  // Self-healing 3-stage dependency installer:
  // 1) --legacy-peer-deps
  // 2) --legacy-peer-deps --ignore-scripts (fixes @distube/yt-dlp/script/download.js failures on Windows/Node 26!)
  // 3) --force --ignore-scripts
  const runSelfHealingInstall = (missingDeps: string[]) => {
    const stages = [
      {
        args: ['install', '--no-audit', '--no-fund', '--legacy-peer-deps'],
        label: `[NPM] جاري تثبيت الحزم المطلوبة (${missingDeps.slice(0, 6).join('، ')}${missingDeps.length > 6 ? '...' : ''})...`,
      },
      {
        args: ['install', '--no-audit', '--no-fund', '--legacy-peer-deps', '--ignore-scripts'],
        label: '[AUTO-FIX] فشل سكربت ما بعد التثبيت (مثل yt-dlp/native scripts) — جاري إعادة التثبيت تلقائياً مع --ignore-scripts...',
      },
      {
        args: ['install', '--no-audit', '--no-fund', '--force', '--ignore-scripts'],
        label: '[AUTO-FIX] محاولة أخيرة تلقائية لتجاوز تعارض الحزم (--force --ignore-scripts)...',
      },
    ];

    const attempt = (idx: number) => {
      const stage = stages[idx];
      runNpmCommand(stage.args, stage.label, (code, outText) => {
        if (entry.stopping || runningBots.get(bot.id) !== entry) {
          onExit(code, null, true);
          return;
        }
        if (code === 0) {
          if (idx > 0) {
            onLog('system', '[AUTO-FIX] تم إصلاح التثبيت وتخطي السكربتات المتعطلة بنجاح! جاري تشغيل البوت...');
          } else {
            onLog('system', '[NPM] تم تثبيت الحزم بنجاح — جاري تشغيل البوت الآن...');
          }
          if (/yt-dlp/i.test(outText) && fs.existsSync(path.join(botDir, 'fix-ytdlp.js'))) {
            onLog('system', '[AUTO-HINT] تم العثور على fix-ytdlp.js — سيتم تشغيل البوت مباشرة.');
          }
          launchActualBot();
          return;
        }
        if (idx + 1 < stages.length) {
          attempt(idx + 1);
          return;
        }
        runningBots.delete(bot.id);
        onLog('error', `[NPM ERROR] فشلت جميع محاولات التثبيت التلقائية (exit code ${code}).`);
        onExit(code, null, false);
      });
    };

    attempt(0);
  };

  // Install missing Node dependencies automatically in background so HTTP response returns immediately
  const missingDeps = getMissingNodeDependencies(botDir, bot.runtime);
  if (missingDeps.length > 0) {
    runSelfHealingInstall(missingDeps);
  } else {
    launchActualBot();
  }

  return {
    pid: entry.pid,
    botDir,
    startedDisplay: spec.display,
  };
}
