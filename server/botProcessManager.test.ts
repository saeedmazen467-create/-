import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { BotEnvVarDoc, BotFileDoc } from '../src/types/hosting.ts';
import {
  autoDetectStartCommand,
  buildIsolatedBotEnv,
  detectCrashRecoveryAction,
  detectInstallFailureAction,
  extractMissingModuleName,
  getBotDirectorySummary,
  getBotWorkDir,
  getMissingNodeDependencies,
  isSafeBotRelativePath,
  isSafeBotShellCommand,
  isSafeStartCommand,
  isValidNpmPackageName,
  materializeBotFiles,
  resolveStartSpec,
} from './botProcessManager.ts';

test('isSafeBotShellCommand allows safe bot commands and blocks destructive/escape commands', () => {
  assert.equal(isSafeBotShellCommand('npm install --no-audit --legacy-peer-deps --ignore-scripts').ok, true);
  assert.equal(isSafeBotShellCommand('node fix-ytdlp.js').ok, true);
  assert.equal(isSafeBotShellCommand('npm ls --depth=0').ok, true);
  assert.equal(isSafeBotShellCommand('dir').ok, true);
  assert.equal(isSafeBotShellCommand('rm -rf /').ok, false);
  assert.equal(isSafeBotShellCommand('node index.js && del /s /q *').ok, false);
  assert.equal(isSafeBotShellCommand('powershell -Command Get-Process').ok, false);
  assert.equal(isSafeBotShellCommand('type C:\\Windows\\win.ini').ok, false);
  assert.equal(isSafeBotShellCommand('cat ../secret.env').ok, false);
});

test('getBotDirectorySummary reports disk files and node_modules status', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'q1host-sum-'));
  try {
    fs.writeFileSync(path.join(tmpBase, 'package.json'), JSON.stringify({ dependencies: { 'discord.js': '^14.0.0' } }), 'utf8');
    const summary = getBotDirectorySummary(tmpBase, 'nodejs20');
    assert.match(summary, /node_modules present: NO/);
    assert.match(summary, /discord\.js/);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('extractMissingModuleName handles regular, scoped, and skips local/unsafe paths', () => {
  assert.equal(extractMissingModuleName("Error: Cannot find module 'discord.js'"), 'discord.js');
  assert.equal(extractMissingModuleName("Error: Cannot find module '@distube/yt-dlp/dist/index'"), '@distube/yt-dlp');
  assert.equal(extractMissingModuleName("Error: Cannot find package 'ffmpeg-static'"), 'ffmpeg-static');
  assert.equal(extractMissingModuleName("Error: Cannot find module './config.json'"), null);
  assert.equal(extractMissingModuleName("Error: Cannot find module 'node:fs'"), null);
  assert.equal(extractMissingModuleName("Error: Cannot find module 'evil; rm -rf /'"), null);
});

test('detectInstallFailureAction returns approval proposal for @distube/yt-dlp postinstall crash', () => {
  const sampleErr = `npm error path C:\\bots\\abc\\node_modules\\@distube\\yt-dlp\\script\\download.js\nnpm error Node.js v26.14.0\ncommand failed`;
  const proposal = detectInstallFailureAction(sampleErr, 'normal', 'C:\\bots\\abc');
  assert.ok(proposal);
  assert.equal(proposal.type, 'npm_install_ignore_scripts');
  assert.equal(proposal.commandPreview, 'npm install --no-audit --no-fund --legacy-peer-deps --ignore-scripts');
  assert.equal(proposal.riskLevel, 'low');
  assert.ok(proposal.whatWillHappenAr.length >= 2);
});

test('detectInstallFailureAction proposes force on ERESOLVE after ignore_scripts fails', () => {
  const proposal = detectInstallFailureAction('npm ERR! ERESOLVE unable to resolve dependency tree', 'ignore_scripts', '/tmp/bot');
  assert.ok(proposal);
  assert.equal(proposal.type, 'npm_install_force');
  assert.equal(proposal.riskLevel, 'medium');
});

test('detectCrashRecoveryAction returns install proposal only for valid missing npm modules', () => {
  const proposal = detectCrashRecoveryAction("Error: Cannot find module 'ffmpeg-static'", 'nodejs20', '/tmp/bot');
  assert.ok(proposal);
  assert.equal(proposal.type, 'install_missing_package');
  assert.equal(proposal.payload.targetPackage, 'ffmpeg-static');
  assert.equal(detectCrashRecoveryAction("Error: Cannot find module './config.json'", 'nodejs20', '/tmp/bot'), null);
  assert.equal(detectCrashRecoveryAction("Error: Cannot find module 'discord.py'", 'python312', '/tmp/bot'), null);
});

test('getMissingNodeDependencies supports scoped packages', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'q1host-deps-'));
  try {
    fs.writeFileSync(
      path.join(tmpBase, 'package.json'),
      JSON.stringify({ dependencies: { 'discord.js': '^14.0.0', '@distube/yt-dlp': '^2.0.0' } }),
      'utf8',
    );
    fs.mkdirSync(path.join(tmpBase, 'node_modules', 'discord.js'), { recursive: true });
    assert.deepEqual(getMissingNodeDependencies(tmpBase, 'nodejs20'), ['@distube/yt-dlp']);
    fs.mkdirSync(path.join(tmpBase, 'node_modules', '@distube', 'yt-dlp'), { recursive: true });
    assert.deepEqual(getMissingNodeDependencies(tmpBase, 'nodejs20'), []);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('package and start command validators reject shell injection', () => {
  assert.equal(isValidNpmPackageName('@distube/yt-dlp'), true);
  assert.equal(isValidNpmPackageName('ffmpeg-static && whoami'), false);
  assert.equal(isSafeStartCommand('node index.js'), true);
  assert.equal(isSafeStartCommand('node index.js && del /f *'), false);
});

test('autoDetectStartCommand reads package.json, start.bat, or falls back to index.js', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'q1host-auto-'));
  try {
    fs.writeFileSync(path.join(tmpBase, 'index.js'), 'console.log(1);', 'utf8');
    const fromFallback = autoDetectStartCommand('nodejs20', 'node missing.js', tmpBase);
    assert.equal(fromFallback.autoDetected, true);
    assert.equal(fromFallback.command, 'node index.js');

    fs.writeFileSync(
      path.join(tmpBase, 'package.json'),
      JSON.stringify({ scripts: { start: 'node index.js' } }),
      'utf8',
    );
    const fromPkg = autoDetectStartCommand('nodejs20', 'npm start', tmpBase);
    assert.equal(fromPkg.command, 'npm start');

    const tmpBat = fs.mkdtempSync(path.join(os.tmpdir(), 'q1host-bat-'));
    try {
      fs.writeFileSync(path.join(tmpBat, 'start.bat'), '@echo off\nnode index.js\npause\n', 'utf8');
      const fromBat = autoDetectStartCommand('nodejs20', '', tmpBat);
      assert.equal(fromBat.autoDetected, true);
      assert.equal(fromBat.command, 'node index.js');
    } finally {
      fs.rmSync(tmpBat, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('isSafeBotRelativePath blocks traversal, absolute paths, and node_modules', () => {
  assert.equal(isSafeBotRelativePath('config.json'), true);
  assert.equal(isSafeBotRelativePath('src/index.js'), true);
  assert.equal(isSafeBotRelativePath('.env'), true);
  assert.equal(isSafeBotRelativePath('../secret.txt'), false);
  assert.equal(isSafeBotRelativePath('/etc/passwd'), false);
  assert.equal(isSafeBotRelativePath('C:\\Windows\\system32\\cmd.exe'), false);
  assert.equal(isSafeBotRelativePath('node_modules/index.js'), false);
  assert.equal(isSafeBotRelativePath('.package-lock.json'), false);
});

test('getBotWorkDir sanitizes IDs and stays inside base root', () => {
  const base = path.join(os.tmpdir(), 'q1host-test-root');
  const dir = getBotWorkDir('../../evil/id', base);
  assert.equal(dir.startsWith(base + path.sep), true);
});

test('buildIsolatedBotEnv never leaks host server secrets', () => {
  process.env['DISCORD_CLIENT_SECRET'] = 'HOST_SECRET_123';
  process.env['GEMINI_API_KEY'] = 'HOST_GEMINI_456';
  const envVars: BotEnvVarDoc[] = [
    { id: 'PREFIX', key: 'PREFIX', value: '!', isSecret: false },
  ];
  const botEnv = buildIsolatedBotEnv(envVars, 'BOT_TOK_XYZ');
  assert.equal(botEnv['DISCORD_CLIENT_SECRET'], undefined);
  assert.equal(botEnv['GEMINI_API_KEY'], undefined);
  assert.equal(botEnv['PREFIX'], '!');
  assert.equal(botEnv['DISCORD_TOKEN'], 'BOT_TOK_XYZ');
});

test('materializeBotFiles writes config.json and skips node_modules and unsafe paths', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'q1host-mat-'));
  try {
    const files: BotFileDoc[] = [
      { id: '1', path: 'config.json', language: 'json', content: '{"bots":[]}', sizeBytes: 11 },
      { id: '2', path: 'node_modules/index.js', language: 'javascript', content: 'bad', sizeBytes: 3 },
      { id: '3', path: '../escape.js', language: 'javascript', content: 'bad', sizeBytes: 3 },
    ];
    const envs: BotEnvVarDoc[] = [
      { id: 'PREFIX', key: 'PREFIX', value: '!', isSecret: false },
    ];
    const res = materializeBotFiles('bot_1', files, envs, tmpBase);
    assert.equal(res.writtenCount, 1);
    assert.equal(res.skippedCount, 2);
    assert.equal(fs.existsSync(path.join(res.botDir, 'config.json')), true);
    assert.equal(fs.existsSync(path.join(res.botDir, '.env')), true);
    assert.equal(fs.existsSync(path.join(res.botDir, 'node_modules', 'index.js')), false);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('resolveStartSpec unwraps npm start and blocks shell injection', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'q1host-spec-'));
  try {
    fs.writeFileSync(
      path.join(tmpBase, 'package.json'),
      JSON.stringify({ scripts: { start: 'node index.js' } }),
      'utf8',
    );
    const spec = resolveStartSpec('nodejs20', 'npm start', tmpBase);
    assert.deepEqual(spec.args, ['index.js']);
    assert.equal(spec.useShell, false);
    assert.throws(() => resolveStartSpec('nodejs20', 'node index.js; rm -rf /', tmpBase));
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
