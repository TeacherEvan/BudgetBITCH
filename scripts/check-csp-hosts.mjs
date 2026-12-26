#!/usr/bin/env node
// CSP / source-host drift guard.
//
// The Content-Security-Policy is built per request in src/proxy.ts (a static
// CSP in vercel.json would bypass the nonce and was removed). It is the
// browser's allowlist for outbound network calls. When source code starts
// talking to a host that connect-src does not list, the browser silently
// blocks the request and the feature dies in production while every local dev
// build (no CSP header) looks perfectly healthy.
//
// That is exactly how the Currency Converter broke: the component fetches
// https://api.frankfurter.dev but connect-src only allowed the old
// api.frankfurter.app host, so every conversion failed in prod.
//
// This guard:
//   1. reads the CSP directive array from src/proxy.ts;
//   2. asserts script-src is nonce-gated and never allows the production
//      script escape hatches 'unsafe-inline' / 'unsafe-eval';
//   3. scans src/ for literal network origins handed to fetch(),
//      new WebSocket(), dynamic import() and XMLHttpRequest.open(), then
//      asserts each one is covered by a connect-src entry.
//
// Exits 1 on any drift so CI catches the class before it ships again.
//
// Run manually: `node scripts/check-csp-hosts.mjs`

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join, relative } from 'node:path';

const TAG = '[csp-host-guard]';
const currentDirectory = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(currentDirectory, '..');
const proxyPath = resolve(repoRoot, 'src', 'proxy.ts');
const srcRoot = resolve(repoRoot, 'src');

function fail(message) {
  console.error(`${TAG} ${message}`);
  process.exit(1);
}

// Same-origin / loopback destinations are covered by 'self' or never leave the
// dev machine, so they are not CSP drift.
const IGNORED_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '[::1]']);

// ---------------------------------------------------------------------------
// 1. Read the CSP from src/proxy.ts and assert a strict script-src.
// ---------------------------------------------------------------------------

let proxySource;
try {
  proxySource = readFileSync(proxyPath, 'utf8');
} catch (err) {
  fail(`cannot read ${proxyPath}: ${err.message}`);
}

// buildCsp() returns an array of directive string literals joined by '; '.
// Pull that array out, then extract each literal (double quote, single quote
// or backtick) so template interpolation and nested CSP quotes are preserved.
const cspArrayMatch = proxySource.match(
  /return\s*\[([\s\S]*?)\]\s*\.join\(\s*['"];\s*['"]\s*\)/,
);
if (!cspArrayMatch) {
  fail(`no CSP directive array (return [ ... ].join('; ')) found in ${proxyPath}`);
}

const directives = new Map();
for (const line of cspArrayMatch[1].split('\n')) {
  const literal = line.match(/^\s*(["'`])([\s\S]*?)\1\s*,?\s*$/);
  if (!literal) continue;
  const directive = literal[2].match(/^\s*([a-z][a-z0-9-]*)\s+([\s\S]+)$/i);
  if (directive) directives.set(directive[1].toLowerCase(), directive[2].trim());
}

const scriptSrcTokens = directives.get('script-src');
if (!scriptSrcTokens) fail(`the CSP in ${proxyPath} has no script-src directive`);
if (!/'nonce-\$\{nonce\}'/.test(scriptSrcTokens)) {
  fail("script-src must be nonce-gated: expected a 'nonce-${nonce}' token");
}
if (/['"]unsafe-inline['"]/i.test(scriptSrcTokens)) {
  fail("script-src must not allow 'unsafe-inline' — use the per-request nonce");
}
// Next.js documents 'unsafe-eval' as a DEVELOPMENT-only requirement for React
// error stacks. Resolve the `isDev ? ... : ...` branch to the production value
// and assert the escape hatch is absent there. A bare 'unsafe-eval' outside the
// dev branch also survives this resolution and is rejected.
const productionScriptSrc = scriptSrcTokens.replace(
  /\$\{[^}]*?\?\s*(["'])([\s\S]*?)\1\s*:\s*(["'])([\s\S]*?)\3\s*\}/g,
  (_match, _q1, _dev, _q2, prod) => prod,
);
if (/['"]unsafe-eval['"]/i.test(productionScriptSrc)) {
  fail("production script-src must not allow 'unsafe-eval'");
}

const connectSrcTokens = directives.get('connect-src');
if (!connectSrcTokens) fail(`the CSP in ${proxyPath} has no connect-src directive`);

const SCHEME_ONLY = /^[a-z][a-z0-9+.-]*:$/i;

/**
 * Turn a connect-src token into a bare host, or null when the token is not a
 * host at all: 'self' / 'unsafe-inline' / 'nonce-abc' (quoted keywords) and
 * https: / wss: / data: / blob: (scheme keywords) are never hosts.
 */
function tokenToHost(token) {
  if (token.startsWith("'") || token.startsWith('"')) return null;
  if (SCHEME_ONLY.test(token)) return null;
  const host = token
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .split(/[/?#]/)[0]
    .toLowerCase();
  return host === '' ? null : host;
}

const allowedHosts = connectSrcTokens
  .split(/\s+/)
  .filter(Boolean)
  .map(tokenToHost)
  .filter(Boolean);
if (allowedHosts.length === 0) fail('connect-src parsed to zero hosts — check the CSP format');

const scriptAllowedHosts = productionScriptSrc
  .split(/\s+/)
  .filter(Boolean)
  .map(tokenToHost)
  .filter(Boolean);

/** Exact match, or suffix match against a `*.example.com` wildcard entry. */
function isAllowedBy(host, hosts) {
  const candidate = host.toLowerCase();
  if (IGNORED_HOSTS.has(candidate) || IGNORED_HOSTS.has(candidate.split(':')[0])) return true;
  return hosts.some((allowed) => {
    if (allowed === candidate) return true;
    if (!allowed.startsWith('*.')) return false;
    const suffix = allowed.slice(1); // '*.convex.cloud' -> '.convex.cloud'
    return candidate.endsWith(suffix) && candidate.length > suffix.length;
  });
}

function isAllowed(host) {
  return isAllowedBy(host, allowedHosts);
}

// ---------------------------------------------------------------------------
// 2. Collect literal origins used by source under src/.
// ---------------------------------------------------------------------------

const SOURCE_FILE = /\.(ts|tsx)$/;
const TEST_FILE = /\.(test|spec)\.(ts|tsx)$/;
const SKIPPED_DIRS = new Set(['node_modules', '__snapshots__', '__mocks__']);

function walk(dir, found = []) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return found;
  }
  for (const name of entries) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (!SKIPPED_DIRS.has(name)) walk(full, found);
    } else if (SOURCE_FILE.test(name) && !TEST_FILE.test(name)) {
      found.push(full);
    }
  }
  return found;
}

// fetch( / fetchImpl( / apiFetch( | new WebSocket( | import( | <xhr-ish>.open(
const CALL_SITE = new RegExp(
  [
    String.raw`\bfetch\s*\(`,
    String.raw`\b[A-Za-z_$][\w$]*[fF]etch[\w$]*\s*\(`,
    String.raw`\bfetch[A-Za-z0-9_$]+\s*\(`,
    String.raw`\bnew\s+WebSocket\s*\(`,
    String.raw`(?<![.\w$])\bimport\s*\(`,
    String.raw`(?:\bXMLHttpRequest\s*\(\s*\)|\b[\w$]*[xX][hH][rR][\w$]*)\s*\.\s*open\s*\(`,
  ].join('|'),
  'g',
);

// A URL literal living inside a quoted string (single, double or template).
const URL_LITERAL = /['"`]\s*((?:https?|wss?):\/\/[^'"`\s]*)/gi;

// Module-level `const NAME = 'https://…'` so `fetch(NAME)` still resolves.
const URL_CONSTANT =
  /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::\s*[^=;]+)?=\s*(['"`])((?:https?|wss?):\/\/[^'"`]*)\2/g;

const BARE_IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/** Slice the balanced argument list starting at the call's opening paren. */
function readArguments(source, openParenIndex) {
  let depth = 0;
  for (let i = openParenIndex; i < source.length; i++) {
    const ch = source[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return source.slice(openParenIndex + 1, i);
    }
  }
  return source.slice(openParenIndex + 1, openParenIndex + 501);
}

/** scheme + host of an absolute URL, or null when the host is built at runtime. */
function originOf(url) {
  const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#'"`\s]*)/i.exec(url);
  if (!match) return null;
  const host = match[2].replace(/^[^@]*@/, '');
  if (host === '' || host.includes('${')) return null; // interpolated host — not statically checkable
  return { scheme: match[1].toLowerCase(), host: host.toLowerCase() };
}

function lineOf(source, index) {
  let line = 1;
  for (let i = 0; i < index; i++) if (source[i] === '\n') line++;
  return line;
}

const files = walk(srcRoot);
const usages = []; // { host, scheme, file, line }
const seen = new Set();

for (const file of files) {
  const source = readFileSync(file, 'utf8');
  const relativePath = relative(repoRoot, file);

  const constants = new Map();
  for (const match of source.matchAll(URL_CONSTANT)) constants.set(match[1], match[3]);

  for (const call of source.matchAll(CALL_SITE)) {
    const openParenIndex = call.index + call[0].length - 1;
    const args = readArguments(source, openParenIndex);
    const line = lineOf(source, call.index);

    const urls = [...args.matchAll(URL_LITERAL)].map((m) => m[1]);
    if (urls.length === 0) {
      const firstArg = args.split(',')[0].trim();
      if (BARE_IDENTIFIER.test(firstArg) && constants.has(firstArg)) urls.push(constants.get(firstArg));
    }

    for (const url of urls) {
      const origin = originOf(url);
      if (!origin) continue;
      const key = `${origin.host}|${relativePath}|${line}`;
      if (seen.has(key)) continue;
      seen.add(key);
      usages.push({ ...origin, file: relativePath, line, kind: 'connect' });
    }
  }

  // Dynamic <script src="https://…"> loaded at runtime: must be allowed by
  // script-src (a nonce alone does not authorise external script hosts).
  const SCRIPT_SRC_ASSIGN =
    /\bsrc\s*=\s*(?:([A-Za-z_$][\w$]*)|(['"`])((?:https?):\/\/[^'"`\s]+)\2)/g;
  for (const match of source.matchAll(SCRIPT_SRC_ASSIGN)) {
    const url = match[1] ? constants.get(match[1]) : match[3];
    if (!url) continue;
    const origin = originOf(url);
    if (!origin) continue;
    const line = lineOf(source, match.index);
    const key = `script|${origin.host}|${relativePath}|${line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    usages.push({ ...origin, file: relativePath, line, kind: 'script' });
  }

  // Worker asset paths (tesseract langPath/corePath/workerPath) are fetched
  // from the browser, so external hosts must be in connect-src. Covers both
  // inline option objects and helpers whose name ends in LangPath.
  const assetSnippets = [];
  for (const match of source.matchAll(/\b(?:langPath|corePath|workerPath)\s*:\s*([^,\n}]+)/g)) {
    assetSnippets.push({ text: match[1], index: match.index });
  }
  for (const match of source.matchAll(/function\s+[A-Za-z_$][\w$]*LangPath[^{]*\{([\s\S]*?)\n\}/g)) {
    assetSnippets.push({ text: match[1], index: match.index });
  }
  for (const snippet of assetSnippets) {
    for (const ident of snippet.text.matchAll(/\b[A-Za-z_$][\w$]*\b/g)) {
      const url = constants.get(ident[0]);
      if (!url) continue;
      const origin = originOf(url);
      if (!origin) continue;
      const line = lineOf(source, snippet.index);
      const key = `asset|${origin.host}|${relativePath}|${line}`;
      if (seen.has(key)) continue;
      seen.add(key);
      usages.push({ ...origin, file: relativePath, line, kind: 'connect' });
    }
  }
}

// ---------------------------------------------------------------------------
// 3. Report drift.
// ---------------------------------------------------------------------------

const violations = usages.filter((usage) =>
  usage.kind === 'script'
    ? !isAllowedBy(usage.host, scriptAllowedHosts)
    : !isAllowed(usage.host),
);

if (violations.length > 0) {
  for (const violation of violations) {
    const directive = violation.kind === 'script' ? 'script-src' : 'connect-src';
    console.error(
      `CSP missing host: ${violation.host} (${directive}) used in ${violation.file}:${violation.line}`,
    );
  }
  console.error(
    `${TAG} Fix: add the host to the connect-src (or script-src for runtime-loaded ` +
      `scripts) directive of the Content-Security-Policy built in ${proxyPath}, ` +
      `or stop calling it from the browser.`,
  );
  process.exit(1);
}

const distinctHosts = [...new Set(usages.map((usage) => usage.host))].sort();
console.log(
  `${TAG} OK: ${distinctHosts.length} literal host(s) across ${files.length} source files ` +
    `are all allowed by connect-src/script-src${distinctHosts.length > 0 ? ` (${distinctHosts.join(', ')})` : ''}.`,
);
