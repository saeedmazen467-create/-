import assert from 'node:assert/strict';
import test from 'node:test';
import type { BotEnvVarDoc, BotFileDoc } from '../src/types/hosting.ts';
import {
  formatTokenLocationsForPrompt,
  getSafeDetectedTokens,
  redactTextSecrets,
  resolvePrimaryBotToken,
  shouldSkipScanFile,
} from './tokenScanner.ts';

const FAKE_TOK_1 = 'FAKE11111111111111111111.AAaa11.FAKE_SECRET_PART_ONE_1234567890';
const FAKE_TOK_2 = 'FAKE22222222222222222222.BBbb22.FAKE_SECRET_PART_TWO_0987654321';
const FAKE_TOK_3 = 'FAKE33333333333333333333.CCcc33.FAKE_SECRET_PART_THREE_11223344';

function mkFile(path: string, content: string, language: BotFileDoc['language'] = 'json'): BotFileDoc {
  return { id: path, path, content, language, sizeBytes: content.length };
}

test('skips node_modules and lockfiles', () => {
  assert.equal(shouldSkipScanFile('node_modules/index.js'), true);
  assert.equal(shouldSkipScanFile('.package-lock.json'), true);
  assert.equal(shouldSkipScanFile('package-lock.json'), true);
  assert.equal(shouldSkipScanFile('config.json'), false);
  assert.equal(shouldSkipScanFile('src/bot.js'), false);
});

test('detects multi-bot tokens inside nested config.json array with labels and masks them', () => {
  const configJson = JSON.stringify(
    {
      bots: [
        { name: 'Music 1', token: FAKE_TOK_1, voiceChannelId: '1567199520889118760', prefix: '!' },
        { name: 'Music 2', token: FAKE_TOK_2, voiceChannelId: '1567223424479133897', prefix: '!' },
        { name: 'Music 3', token: 'YOUR_TOKEN_HERE', voiceChannelId: '1528377021841932368', prefix: '!' },
      ],
    },
    null,
    2,
  );
  const files = [
    mkFile('config.json', configJson, 'json'),
    mkFile('node_modules/index.js', `const x = "${FAKE_TOK_3}";`, 'javascript'),
  ];

  const detected = getSafeDetectedTokens(files);
  assert.equal(detected.length, 3);
  assert.equal(detected[0].label, 'Music 1');
  assert.equal(detected[0].jsonPath, 'bots[0].token');
  assert.equal(detected[0].hasValue, true);
  assert.equal(detected[0].isPlaceholder, false);
  assert.equal(detected[0].previewMasked.includes(FAKE_TOK_1), false);

  assert.equal(detected[1].label, 'Music 2');
  assert.equal(detected[1].jsonPath, 'bots[1].token');
  assert.equal(detected[1].isPlaceholder, false);

  assert.equal(detected[2].label, 'Music 3');
  assert.equal(detected[2].isPlaceholder, true);

  const summary = formatTokenLocationsForPrompt(detected);
  assert.equal(summary.includes('Music 1'), true);
  assert.equal(summary.includes(FAKE_TOK_1), false);
});

test('detects .env file tokens and inline code tokens and redacts secrets', () => {
  const files = [
    mkFile('.env', `DISCORD_TOKEN=${FAKE_TOK_1}\nPREFIX=!`, 'env'),
    mkFile('bot.js', `const t = process.env.BOT_TOKEN;\nclient.login("${FAKE_TOK_2}");`, 'javascript'),
  ];

  const detected = getSafeDetectedTokens(files);
  assert.equal(detected.some((d) => d.sourceType === 'env_file' && d.keyName === 'DISCORD_TOKEN'), true);
  assert.equal(detected.some((d) => d.sourceType === 'code_literal'), true);
  assert.equal(detected.some((d) => d.sourceType === 'code_env_ref' && d.envVarRef === 'BOT_TOKEN'), true);

  const redacted = redactTextSecrets(files[0].content + '\n' + files[1].content);
  assert.equal(redacted.includes(FAKE_TOK_1), false);
  assert.equal(redacted.includes(FAKE_TOK_2), false);
  assert.equal(redacted.includes('<REDACTED_TOKEN:'), true);
});

test('resolvePrimaryBotToken prefers panel env, then falls back to config.json files', () => {
  const files = [
    mkFile(
      'config.json',
      JSON.stringify({ bots: [{ name: 'Music 1', token: FAKE_TOK_1 }] }, null, 2),
      'json',
    ),
  ];

  const fromFile = resolvePrimaryBotToken([], files);
  assert.equal(fromFile.source, 'file');
  assert.equal(fromFile.token, FAKE_TOK_1);
  assert.equal(fromFile.filePath, 'config.json');
  assert.equal(fromFile.label, 'Music 1');

  const panelEnvs: BotEnvVarDoc[] = [
    { id: 'DISCORD_TOKEN', key: 'DISCORD_TOKEN', value: FAKE_TOK_3, isSecret: true },
  ];
  const fromPanel = resolvePrimaryBotToken(panelEnvs, files);
  assert.equal(fromPanel.source, 'env_panel');
  assert.equal(fromPanel.token, FAKE_TOK_3);
});
