import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addRequirement,
  checkCodeSyntax,
  parsePackageJsonDeps,
  parseRequirementsTxt,
  removePackageJsonDep,
  removeRequirement,
  setPackageJsonDep,
  tokenizeLine,
} from './codeTools';

test('tokenizeLine highlights JS keywords, strings, comments, and numbers safely', () => {
  const tokens = tokenizeLine(`const TOKEN = 'abc'; // secret`, 'javascript');
  assert.equal(tokens.some((t) => t.type === 'keyword' && t.text === 'const'), true);
  assert.equal(tokens.some((t) => t.type === 'string' && t.text === `'abc'`), true);
  assert.equal(tokens.some((t) => t.type === 'comment' && t.text === '// secret'), true);
});

test('tokenizeLine detects JSON keys and .env assignments', () => {
  const jsonTokens = tokenizeLine(`  "antiLink": true`, 'json');
  assert.equal(jsonTokens.some((t) => t.type === 'property' && t.text === '"antiLink"'), true);
  assert.equal(jsonTokens.some((t) => t.type === 'keyword' && t.text === 'true'), true);

  const envTokens = tokenizeLine(`DISCORD_TOKEN=xyz123`, 'env');
  assert.equal(envTokens[0].type, 'property');
  assert.equal(envTokens[2].type, 'string');
});

test('checkCodeSyntax validates JSON, JS braces, and missing token warnings', () => {
  const badJson = checkCodeSyntax('{ "bad": }', 'json', 'rules.json');
  assert.equal(badJson[0].level, 'error');

  const goodJson = checkCodeSyntax('{"ok":true}', 'json', 'rules.json');
  assert.equal(goodJson[0].level, 'ok');

  const badJs = checkCodeSyntax('function test() { console.log("hi")', 'javascript', 'bot.js');
  assert.equal(badJs.some((d) => d.level === 'error'), true);
  assert.equal(badJs.some((d) => d.level === 'warn' && d.message.includes('DISCORD_TOKEN')), true);
});

test('package.json dependency helpers add, list, and remove packages cleanly', () => {
  const base = JSON.stringify({ name: 'demo', dependencies: { 'discord.js': '^14.16.3' } });
  const updated = setPackageJsonDep(base, 'axios', '^1.7.7');
  assert.equal(parsePackageJsonDeps(updated).length, 2);
  const removed = removePackageJsonDep(updated, 'discord.js');
  assert.deepEqual(parsePackageJsonDeps(removed), [{ name: 'axios', version: '^1.7.7' }]);
});

test('requirements.txt helpers parse, add, and remove packages cleanly', () => {
  const base = 'discord.py>=2.4.0\n';
  const added = addRequirement(base, 'aiohttp', '>=3.10.5');
  assert.equal(parseRequirementsTxt(added).length, 2);
  const removed = removeRequirement(added, 'discord.py');
  assert.deepEqual(parseRequirementsTxt(removed), [{ name: 'aiohttp', version: '>=3.10.5' }]);
});
