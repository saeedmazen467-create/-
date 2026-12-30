import type { BotEnvVarDoc, BotFileDoc, DetectedTokenLocation } from '../src/types/hosting.ts';

// Official Discord Bot Token shape: 3 dot-separated base64url-like segments
const DISCORD_TOKEN_REGEX = /\b([A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{5,8}\.[A-Za-z0-9_-]{24,})\b/g;
const SINGLE_TOKEN_REGEX = /^[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{5,8}\.[A-Za-z0-9_-]{24,}$/;

const TOKEN_KEY_REGEX = /(?:^|[_.-])(token|bot_?token|discord_?token|auth_?token)(?:$|[_.-])/i;
const PLACEHOLDER_REGEX =
  /^(your[_-\s]*token|put[_-\s]*token|token[_-\s]*here|replace[_-\s]*me|example|changeme|placeholder|xxx+|abc+|\.{3,}|<[^>]+>|ضع.*توكن.*|توكن.*هنا)/i;

export interface RawTokenMatch extends DetectedTokenLocation {
  rawValue: string;
}

export interface PrimaryTokenResolution {
  token: string;
  source: 'env_panel' | 'file' | 'missing';
  filePath?: string;
  keyName?: string;
  label?: string;
  jsonPath?: string;
}

export function shouldSkipScanFile(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase();
  if (
    normalized.startsWith('node_modules/') ||
    normalized.includes('/node_modules/') ||
    normalized.startsWith('.git/') ||
    normalized.includes('/.git/') ||
    normalized.startsWith('dist/') ||
    normalized.includes('/dist/')
  ) {
    return true;
  }
  const base = normalized.split('/').pop() || normalized;
  return (
    base === 'package-lock.json' ||
    base === '.package-lock.json' ||
    base === 'yarn.lock' ||
    base === 'pnpm-lock.yaml' ||
    base === 'bun.lock' ||
    base === 'bun.lockb'
  );
}

export function maskSecretToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 10) return '****';
  return `${trimmed.slice(0, 6)}...****...${trimmed.slice(-4)}`;
}

export function isPlaceholderValue(raw: string): boolean {
  const trimmed = raw.trim().replace(/^['"]|['"]$/g, '');
  if (!trimmed || trimmed.length < 10) return true;
  if (PLACEHOLDER_REGEX.test(trimmed)) return true;
  if (trimmed.includes('process.env') || trimmed.includes('os.getenv') || trimmed.includes('os.environ')) {
    return true;
  }
  return false;
}

export function looksLikeDiscordToken(raw: string): boolean {
  const trimmed = raw.trim().replace(/^['"]|['"]$/g, '');
  return SINGLE_TOKEN_REGEX.test(trimmed);
}

function findLineNumber(content: string, needle: string, fallback = 1): number {
  if (!needle) return fallback;
  const idx = content.indexOf(needle);
  if (idx < 0) return fallback;
  let line = 1;
  for (let i = 0; i < idx; i++) {
    if (content.charCodeAt(i) === 10) line++;
  }
  return line;
}

function extractSiblingLabel(obj: Record<string, unknown>): string | undefined {
  for (const key of ['name', 'label', 'title', 'id', 'botName', 'bot_name']) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim().slice(0, 60);
    }
  }
  return undefined;
}

function scanJsonNode(
  node: unknown,
  filePath: string,
  content: string,
  jsonPath: string,
  results: RawTokenMatch[],
  depth = 0,
): void {
  if (depth > 8 || node === null || node === undefined) return;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      scanJsonNode(node[i], filePath, content, `${jsonPath}[${i}]`, results, depth + 1);
    }
    return;
  }
  if (typeof node !== 'object') return;

  const obj = node as Record<string, unknown>;
  const siblingLabel = extractSiblingLabel(obj);

  for (const [key, val] of Object.entries(obj)) {
    const nextPath = jsonPath ? `${jsonPath}.${key}` : key;
    if (typeof val === 'string') {
      const keyLooksLikeToken = TOKEN_KEY_REGEX.test(key);
      const valLooksLikeToken = looksLikeDiscordToken(val);
      if (keyLooksLikeToken || valLooksLikeToken) {
        const trimmed = val.trim();
        const placeholder = isPlaceholderValue(trimmed);
        const lineNeedle = trimmed
          ? `"${key}": "${trimmed.slice(0, Math.min(24, trimmed.length))}`
          : `"${key}"`;
        const lineNumber = findLineNumber(content, lineNeedle, findLineNumber(content, `"${key}"`, 1));
        results.push({
          filePath,
          lineNumber,
          sourceType: 'json_key',
          keyName: key,
          jsonPath: nextPath,
          label: siblingLabel,
          hasValue: Boolean(trimmed),
          isPlaceholder: placeholder,
          previewMasked: trimmed && !placeholder ? maskSecretToken(trimmed) : trimmed ? '(placeholder)' : '(فارغ)',
          rawValue: placeholder ? '' : trimmed,
        });
      }
    } else if (typeof val === 'object' && val !== null) {
      scanJsonNode(val, filePath, content, nextPath, results, depth + 1);
    }
  }
}

function scanEnvFile(file: BotFileDoc, results: RawTokenMatch[]): void {
  const lines = file.content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i].trim();
    if (!rawLine || rawLine.startsWith('#')) continue;
    const eqIdx = rawLine.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = rawLine.slice(0, eqIdx).trim();
    const rawVal = rawLine.slice(eqIdx + 1).trim().replace(/^['"]|['"]$/g, '');
    if (TOKEN_KEY_REGEX.test(key) || looksLikeDiscordToken(rawVal)) {
      const placeholder = isPlaceholderValue(rawVal);
      results.push({
        filePath: file.path,
        lineNumber: i + 1,
        sourceType: 'env_file',
        keyName: key,
        hasValue: Boolean(rawVal),
        isPlaceholder: placeholder,
        previewMasked: rawVal && !placeholder ? maskSecretToken(rawVal) : rawVal ? '(placeholder)' : '(فارغ)',
        rawValue: placeholder ? '' : rawVal,
      });
    }
  }
}

function scanCodeFile(file: BotFileDoc, results: RawTokenMatch[]): void {
  const lines = file.content.split(/\r?\n/);
  const seenTokens = new Set<string>();
  const seenEnvRefs = new Set<string>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;

    // 1) Literal Discord tokens anywhere in code
    DISCORD_TOKEN_REGEX.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = DISCORD_TOKEN_REGEX.exec(line)) !== null) {
      const tok = m[1];
      if (seenTokens.has(tok)) continue;
      seenTokens.add(tok);
      results.push({
        filePath: file.path,
        lineNumber: lineNo,
        sourceType: 'code_literal',
        keyName: 'inline_token',
        hasValue: true,
        isPlaceholder: false,
        previewMasked: maskSecretToken(tok),
        rawValue: tok,
      });
    }

    // 2) Environment variable references (e.g. process.env.DISCORD_TOKEN, os.getenv("BOT_TOKEN"))
    const envRefRegex = /(?:process\.env\.([A-Za-z_][A-Za-z0-9_]*)|process\.env\[['"]([A-Za-z_][A-Za-z0-9_]*)['"]\]|os\.(?:getenv|environ\.get)\(\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"])/g;
    let em: RegExpExecArray | null;
    while ((em = envRefRegex.exec(line)) !== null) {
      const varName = em[1] || em[2] || em[3];
      if (!varName || !TOKEN_KEY_REGEX.test(varName) || seenEnvRefs.has(varName)) continue;
      seenEnvRefs.add(varName);
      results.push({
        filePath: file.path,
        lineNumber: lineNo,
        sourceType: 'code_env_ref',
        keyName: varName,
        envVarRef: varName,
        hasValue: false,
        isPlaceholder: false,
        previewMasked: `env:${varName}`,
        rawValue: '',
      });
    }
  }
}

export function scanFilesWithRaw(files: BotFileDoc[]): RawTokenMatch[] {
  const results: RawTokenMatch[] = [];
  for (const file of files) {
    if (shouldSkipScanFile(file.path)) continue;
    const lower = file.path.toLowerCase();
    const base = lower.split('/').pop() || lower;

    if (base === '.env' || base.endsWith('.env')) {
      scanEnvFile(file, results);
      continue;
    }

    if (lower.endsWith('.json') || file.language === 'json') {
      try {
        const parsed = JSON.parse(file.content);
        scanJsonNode(parsed, file.path, file.content, '', results, 0);
        continue;
      } catch {
        // Invalid JSON: fall through to regex token scan so users still get detections
      }
    }

    scanCodeFile(file, results);
  }
  return results;
}

export function getSafeDetectedTokens(files: BotFileDoc[]): DetectedTokenLocation[] {
  return scanFilesWithRaw(files).map(({ rawValue: _raw, ...safe }) => safe);
}

export function resolvePrimaryBotToken(
  envs: BotEnvVarDoc[],
  files: BotFileDoc[],
): PrimaryTokenResolution {
  // 1) Explicit DISCORD_TOKEN in panel .env vars
  const explicit = envs.find((e) => e.key === 'DISCORD_TOKEN')?.value.trim() || '';
  if (explicit && !isPlaceholderValue(explicit)) {
    return { token: explicit, source: 'env_panel', keyName: 'DISCORD_TOKEN' };
  }

  // 2) Any *TOKEN* key in panel .env vars with a non-placeholder value
  for (const env of envs) {
    const val = env.value.trim();
    if (val && (TOKEN_KEY_REGEX.test(env.key) || looksLikeDiscordToken(val)) && !isPlaceholderValue(val)) {
      return { token: val, source: 'env_panel', keyName: env.key };
    }
  }

  // 3) Valid tokens found inside bot files (.env file, config.json, settings.json, code literals)
  const matches = scanFilesWithRaw(files).filter((m) => m.hasValue && !m.isPlaceholder && m.rawValue);
  // Prefer Discord-shaped tokens first, then JSON/env keys
  const preferred =
    matches.find((m) => looksLikeDiscordToken(m.rawValue)) ||
    matches.find((m) => m.sourceType === 'env_file') ||
    matches.find((m) => m.sourceType === 'json_key') ||
    matches[0];

  if (preferred) {
    return {
      token: preferred.rawValue,
      source: 'file',
      filePath: preferred.filePath,
      keyName: preferred.keyName,
      label: preferred.label,
      jsonPath: preferred.jsonPath,
    };
  }

  return { token: '', source: 'missing' };
}

export function redactTextSecrets(text: string): string {
  // 1) Redact literal Discord-shaped tokens anywhere
  let out = text.replace(DISCORD_TOKEN_REGEX, (tok) => `<REDACTED_TOKEN:${maskSecretToken(tok)}>`);

  // 2) Redact JSON token key values (e.g., "token": "...")
  out = out.replace(
    /("(?:token|bot_?token|discord_?token|auth_?token)"\s*:\s*")([^"]*)(")/gi,
    (_full, prefix: string, val: string, suffix: string) => {
      if (!val.trim()) return `${prefix}${suffix}`;
      if (val.startsWith('<REDACTED_TOKEN:')) return `${prefix}${val}${suffix}`;
      if (isPlaceholderValue(val)) return `${prefix}${val}${suffix}`;
      return `${prefix}<REDACTED_TOKEN:${maskSecretToken(val)}>${suffix}`;
    },
  );

  // 3) Redact .env style token assignments
  out = out.replace(
    /^(\s*(?:DISCORD_TOKEN|BOT_TOKEN|AUTH_TOKEN|[A-Z0-9_]*TOKEN[A-Z0-9_]*)\s*=\s*)(.+)$/gim,
    (_full, prefix: string, val: string) => {
      const cleaned = val.trim().replace(/^['"]|['"]$/g, '');
      if (!cleaned) return `${prefix}`;
      if (cleaned.startsWith('<REDACTED_TOKEN:')) return `${prefix}${cleaned}`;
      if (isPlaceholderValue(cleaned)) return `${prefix}${cleaned}`;
      return `${prefix}<REDACTED_TOKEN:${maskSecretToken(cleaned)}>`;
    },
  );

  return out;
}

export function formatTokenLocationsForPrompt(locations: DetectedTokenLocation[]): string {
  if (locations.length === 0) return 'None detected in project files.';
  return locations
    .map((loc, i) => {
      const who = loc.label ? ` [name="${loc.label}"]` : '';
      const pathPart = loc.jsonPath ? ` key=${loc.jsonPath}` : ` key=${loc.keyName}`;
      const state =
        loc.sourceType === 'code_env_ref'
          ? `references env var ${loc.envVarRef}`
          : loc.hasValue && !loc.isPlaceholder
            ? `VALUE_PRESENT (${loc.previewMasked})`
            : loc.isPlaceholder
              ? 'PLACEHOLDER'
              : 'EMPTY';
      return `${i + 1}. ${loc.filePath}:${loc.lineNumber}${who}${pathPart} (${loc.sourceType}) -> ${state}`;
    })
    .join('\n');
}
