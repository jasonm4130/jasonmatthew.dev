#!/usr/bin/env node
/**
 * Deterministic structural, numerical, and technical-identifier parity checker
 * for MDX articles and project case studies.
 *
 * Pure Node ESM with zero external dependencies.
 *
 * Usage:
 *   node scripts/prose-parity.mjs <original.mdx> <candidate.mdx> [options]
 *
 * Options:
 *   --json                   Print machine-readable JSON report
 *   --allow-frontmatter-diff Allow frontmatter YAML text differences (schema still checked)
 *   --schema <kind>          article (default) | project | none
 *   --slop                   Run scripts/slop_tells.py --json as non-blocking telemetry
 */

import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SLOP_SCRIPT = path.join(__dirname, 'slop_tells.py');

export const ARTICLE_KINDS = ['essay', 'buildlog', 'incident', 'architecture'];

const FRONTMATTER_RE = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

// ---------------------------------------------------------------------------
// Zero-dependency YAML subset parser for content.config.ts frontmatter
// ---------------------------------------------------------------------------

function stripYamlComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote === "'") {
      if (ch === "'" && line[i + 1] === "'") {
        i++;
      } else if (ch === "'") {
        quote = null;
      }
    } else if (quote === '"') {
      if (ch === '\\') {
        i++;
      } else if (ch === '"') {
        quote = null;
      }
    } else {
      if (ch === "'" || ch === '"') {
        quote = ch;
      } else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
        return line.slice(0, i).trimEnd();
      }
    }
  }
  return line;
}

function parseYamlScalar(raw) {
  const s = raw.trim();
  if (s === '' || s === 'null' || s === '~') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (/^[+-]?\d+(?:\.\d+)?$/.test(s)) return Number(s);
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
    const inner = s.slice(1, -1);
    if (s.startsWith("'")) return inner.replace(/''/g, "'");
    return inner.replace(/\\(["\\ntr])/g, (_, esc) => {
      if (esc === 'n') return '\n';
      if (esc === 't') return '\t';
      if (esc === 'r') return '\r';
      return esc;
    });
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    const items = [];
    let current = '';
    let quote = null;
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i];
      if (quote) {
        current += ch;
        if (quote === "'" && ch === "'" && inner[i + 1] === "'") {
          current += inner[++i];
        } else if (quote === '"' && ch === '\\' && i + 1 < inner.length) {
          current += inner[++i];
        } else if (ch === quote) {
          quote = null;
        }
      } else if (ch === "'" || ch === '"') {
        quote = ch;
        current += ch;
      } else if (ch === ',') {
        items.push(parseYamlScalar(current));
        current = '';
      } else {
        current += ch;
      }
    }
    if (quote !== null) throw new Error(`Unclosed quote in inline array: ${s}`);
    if (current.trim() !== '') items.push(parseYamlScalar(current));
    return items;
  }
  // Check for unbalanced brackets/quotes in unquoted scalars
  if (
    (s.startsWith('[') && !s.endsWith(']')) ||
    (s.startsWith("'") && !s.endsWith("'")) ||
    (s.startsWith('"') && !s.endsWith('"'))
  ) {
    throw new Error(`Malformed YAML scalar: ${s}`);
  }
  return s;
}

function splitKeyValue(text) {
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote === "'") {
      if (ch === "'" && text[i + 1] === "'") i++;
      else if (ch === "'") quote = null;
    } else if (quote === '"') {
      if (ch === '\\') i++;
      else if (ch === '"') quote = null;
    } else {
      if (ch === "'" || ch === '"') quote = ch;
      else if (ch === ':' && (i + 1 === text.length || /\s/.test(text[i + 1]))) {
        return [text.slice(0, i).trim(), text.slice(i + 1).trim()];
      }
    }
  }
  return null;
}

export function parseYamlSubset(yamlText) {
  const lines = yamlText.split(/\r?\n/);
  const result = {};
  let i = 0;

  while (i < lines.length) {
    const rawLine = stripYamlComment(lines[i]);
    if (!rawLine.trim()) {
      i++;
      continue;
    }
    if (/^\s/.test(rawLine)) {
      throw new Error(`Unexpected indentation at line ${i + 1}: ${rawLine}`);
    }
    const kv = splitKeyValue(rawLine);
    if (!kv) {
      throw new Error(`Invalid YAML key/value at line ${i + 1}: ${rawLine}`);
    }
    const [key, rest] = kv;
    if (!key) throw new Error(`Empty YAML key at line ${i + 1}`);

    if (rest === '|' || rest === '>') {
      const fold = rest === '>';
      const blockLines = [];
      i++;
      let baseIndent = null;
      while (i < lines.length) {
        const nextLine = lines[i];
        if (!nextLine.trim()) {
          blockLines.push('');
          i++;
          continue;
        }
        const indentMatch = nextLine.match(/^(\s+)/);
        if (!indentMatch) break;
        const indent = indentMatch[1].length;
        if (baseIndent === null) baseIndent = indent;
        if (indent < baseIndent) break;
        blockLines.push(nextLine.slice(baseIndent));
        i++;
      }
      result[key] = fold ? blockLines.join(' ').trim() : blockLines.join('\n').trimEnd();
      continue;
    }

    if (rest !== '') {
      result[key] = parseYamlScalar(rest);
      i++;
      continue;
    }

    // Nested array or object block
    i++;
    const nestedLines = [];
    while (i < lines.length) {
      const nextRaw = stripYamlComment(lines[i]);
      if (!nextRaw.trim()) {
        i++;
        continue;
      }
      if (!/^\s+/.test(nextRaw)) break;
      nestedLines.push(nextRaw);
      i++;
    }

    if (nestedLines.length === 0) {
      result[key] = null;
      continue;
    }

    const firstTrim = nestedLines[0].trimStart();
    if (firstTrim.startsWith('- ') || firstTrim === '-') {
      const arr = [];
      let idx = 0;
      while (idx < nestedLines.length) {
        const line = nestedLines[idx];
        const indent = line.match(/^(\s*)/)[1].length;
        const trimmed = line.trim();
        if (!trimmed.startsWith('-')) {
          throw new Error(`Expected array item for "${key}": ${line}`);
        }
        const afterDash = trimmed.slice(1).trim();
        const itemKv = afterDash ? splitKeyValue(afterDash) : null;
        if (itemKv || afterDash === '') {
          const obj = {};
          if (itemKv) {
            obj[itemKv[0]] = parseYamlScalar(itemKv[1]);
          }
          idx++;
          while (idx < nestedLines.length) {
            const subLine = nestedLines[idx];
            const subIndent = subLine.match(/^(\s*)/)[1].length;
            if (subIndent <= indent) break;
            const subKv = splitKeyValue(subLine.trim());
            if (!subKv) throw new Error(`Invalid nested object line in "${key}": ${subLine}`);
            obj[subKv[0]] = parseYamlScalar(subKv[1]);
            idx++;
          }
          arr.push(obj);
        } else {
          arr.push(parseYamlScalar(afterDash));
          idx++;
        }
      }
      result[key] = arr;
    } else {
      const obj = {};
      for (const line of nestedLines) {
        const subKv = splitKeyValue(line.trim());
        if (!subKv) throw new Error(`Invalid nested mapping in "${key}": ${line}`);
        obj[subKv[0]] = parseYamlScalar(subKv[1]);
      }
      result[key] = obj;
    }
  }

  return result;
}

export function extractFrontmatterBlock(text) {
  const match = text.match(FRONTMATTER_RE);
  if (!match) return null;
  return {
    rawBlock: match[0],
    yaml: match[1],
    endIndex: match[0].length,
  };
}

function isValidDateValue(val) {
  if (typeof val !== 'string' || !val.trim()) return false;
  if (/^\d{4}-\d{2}-\d{2}$/.test(val)) {
    const [y, m, d] = val.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }
  const ts = Date.parse(val);
  return Number.isFinite(ts);
}

function isStringArray(val) {
  return Array.isArray(val) && val.every((x) => typeof x === 'string');
}

function isValidUrl(val) {
  if (typeof val !== 'string') return false;
  try {
    new URL(val);
    return true;
  } catch {
    return false;
  }
}

export function validateFrontmatterSchema(yamlText, schema = 'article') {
  const errors = [];
  if (schema === 'none') return { ok: true, data: null, errors };

  let data;
  try {
    data = parseYamlSubset(yamlText);
  } catch (err) {
    return { ok: false, data: null, errors: [`Invalid YAML frontmatter: ${err.message}`] };
  }

  if (schema === 'article') {
    if (typeof data.title !== 'string' || !data.title.trim())
      errors.push('frontmatter.title must be a non-empty string');
    if (typeof data.excerpt !== 'string' || !data.excerpt.trim())
      errors.push('frontmatter.excerpt must be a non-empty string');
    if (!isValidDateValue(data.publishDate)) errors.push('frontmatter.publishDate must be a valid ISO/parseable date');
    if (data.updatedDate !== undefined && !isValidDateValue(data.updatedDate)) {
      errors.push('frontmatter.updatedDate must be a valid ISO/parseable date');
    }
    if (data.kind !== undefined && !ARTICLE_KINDS.includes(data.kind)) {
      errors.push(`frontmatter.kind must be one of ${ARTICLE_KINDS.join(', ')}`);
    }
    if (data.draft !== undefined && typeof data.draft !== 'boolean') {
      errors.push('frontmatter.draft must be a boolean');
    }
    if (data.featured !== undefined && typeof data.featured !== 'boolean') {
      errors.push('frontmatter.featured must be a boolean');
    }
    if (data.tags !== undefined && !isStringArray(data.tags)) {
      errors.push('frontmatter.tags must be an array of strings');
    }
    if (data.threads !== undefined && !isStringArray(data.threads)) {
      errors.push('frontmatter.threads must be an array of strings');
    }
    if (data.series !== undefined && (typeof data.series !== 'string' || !data.series.trim())) {
      errors.push('frontmatter.series must be a non-empty string');
    }
    if (
      data.seriesOrder !== undefined &&
      (typeof data.seriesOrder !== 'number' || !Number.isInteger(data.seriesOrder) || data.seriesOrder <= 0)
    ) {
      errors.push('frontmatter.seriesOrder must be a positive integer');
    }
    if (data.image !== undefined) {
      if (!data.image || typeof data.image !== 'object' || typeof data.image.src !== 'string') {
        errors.push('frontmatter.image must have a string src');
      } else if (data.image.alt !== undefined && typeof data.image.alt !== 'string') {
        errors.push('frontmatter.image.alt must be a string');
      }
    }
    if (data.related !== undefined) {
      if (
        !Array.isArray(data.related) ||
        !data.related.every(
          (item) => item && typeof item === 'object' && typeof item.label === 'string' && typeof item.href === 'string',
        )
      ) {
        errors.push('frontmatter.related must be an array of { label, href } objects');
      }
    }
  } else if (schema === 'project') {
    if (typeof data.title !== 'string' || !data.title.trim())
      errors.push('frontmatter.title must be a non-empty string');
    if (typeof data.description !== 'string' || !data.description.trim()) {
      errors.push('frontmatter.description must be a non-empty string');
    }
    if (!isValidDateValue(data.publishDate)) errors.push('frontmatter.publishDate must be a valid ISO/parseable date');
    if (data.technologies !== undefined && !isStringArray(data.technologies)) {
      errors.push('frontmatter.technologies must be an array of strings');
    }
    if (data.featured !== undefined && typeof data.featured !== 'boolean') {
      errors.push('frontmatter.featured must be a boolean');
    }
    if (data.draft !== undefined && typeof data.draft !== 'boolean') {
      errors.push('frontmatter.draft must be a boolean');
    }
    if (data.liveUrl !== undefined && !isValidUrl(data.liveUrl)) {
      errors.push('frontmatter.liveUrl must be a valid URL');
    }
    if (data.githubUrl !== undefined && !isValidUrl(data.githubUrl)) {
      errors.push('frontmatter.githubUrl must be a valid URL');
    }
    if (data.sortOrder !== undefined && (typeof data.sortOrder !== 'number' || !Number.isFinite(data.sortOrder))) {
      errors.push('frontmatter.sortOrder must be a number');
    }
    if (data.threads !== undefined && !isStringArray(data.threads)) {
      errors.push('frontmatter.threads must be an array of strings');
    }
    if (data.related !== undefined) {
      if (
        !Array.isArray(data.related) ||
        !data.related.every(
          (item) => item && typeof item === 'object' && typeof item.label === 'string' && typeof item.href === 'string',
        )
      ) {
        errors.push('frontmatter.related must be an array of { label, href } objects');
      }
    }
    if (data.metrics !== undefined) {
      if (
        !Array.isArray(data.metrics) ||
        !data.metrics.every(
          (item) =>
            item && typeof item === 'object' && typeof item.label === 'string' && typeof item.value === 'string',
        )
      ) {
        errors.push('frontmatter.metrics must be an array of { label, value } objects');
      }
    }
  } else {
    errors.push(`Unknown schema "${schema}" (expected article, project, or none)`);
  }

  return { ok: errors.length === 0, data, errors };
}

// ---------------------------------------------------------------------------
// Fenced code blocks & MDX section splitting
// ---------------------------------------------------------------------------

function normalizeNewlines(text) {
  return text.replace(/\r\n/g, '\n');
}

/**
 * Scan text line-by-line to identify fenced code blocks (` ``` ` and `~~~`, variable fence length).
 */
export function scanFencedCodeBlocks(text) {
  const norm = normalizeNewlines(text);
  const lines = norm.split('\n');
  const blocks = [];
  const inFence = new Array(lines.length).fill(false);

  let active = null;
  let offset = 0;

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const lineStart = offset;
    const lineEnd = offset + line.length;
    offset = lineEnd + 1;

    if (!active) {
      const openMatch = line.match(/^[ \t]{0,3}(`{3,}|~{3,})(.*)$/);
      if (openMatch) {
        const fence = openMatch[1];
        const info = openMatch[2].trim();
        // CommonMark: backtick fence info string cannot contain backticks
        if (fence[0] === '`' && info.includes('`')) continue;
        active = {
          char: fence[0],
          len: fence.length,
          info,
          startLine: idx,
          startOffset: lineStart,
          bodyLines: [],
        };
        inFence[idx] = true;
      }
    } else {
      inFence[idx] = true;
      const closeRe = new RegExp(`^[ \\t]{0,3}${active.char}{${active.len},}[ \\t]*$`);
      if (closeRe.test(line)) {
        blocks.push({
          info: active.info,
          body: active.bodyLines.join('\n'),
          startLine: active.startLine,
          endLine: idx,
          startOffset: active.startOffset,
          endOffset: lineEnd,
        });
        active = null;
      } else {
        active.bodyLines.push(line);
      }
    }
  }

  if (active) {
    blocks.push({
      info: active.info,
      body: active.bodyLines.join('\n'),
      startLine: active.startLine,
      endLine: lines.length - 1,
      startOffset: active.startOffset,
      endOffset: norm.length,
      unclosed: true,
    });
  }

  return { lines, inFence, blocks };
}

function readEsmStatement(lines, inFence, startIdx) {
  const collected = [];
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let escaped = false;

  let idx = startIdx;
  while (idx < lines.length) {
    if (inFence[idx]) break;
    const line = lines[idx];
    collected.push(line);

    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (inSingle) {
        if (ch === '\\') escaped = true;
        else if (ch === "'") inSingle = false;
      } else if (inDouble) {
        if (ch === '\\') escaped = true;
        else if (ch === '"') inDouble = false;
      } else if (inTemplate) {
        if (ch === '\\') escaped = true;
        else if (ch === '`') inTemplate = false;
      } else {
        if (ch === '/' && line[c + 1] === '/') break;
        if (ch === "'") inSingle = true;
        else if (ch === '"') inDouble = true;
        else if (ch === '`') inTemplate = true;
        else if (ch === '{') braceDepth++;
        else if (ch === '}') braceDepth--;
        else if (ch === '(') parenDepth++;
        else if (ch === ')') parenDepth--;
        else if (ch === '[') bracketDepth++;
        else if (ch === ']') bracketDepth--;
      }
    }

    const joined = collected.join('\n');
    const balanced = braceDepth <= 0 && parenDepth <= 0 && bracketDepth <= 0 && !inSingle && !inDouble && !inTemplate;
    if (balanced) {
      // Complete import if it ends with `;` or `from ['"]...['"]` or bare `import ['"]...['"]`
      const isImport = /^\s*import\b/.test(joined);
      const importDone =
        /;\s*$/.test(line) ||
        /\bfrom\s+['"][^'"]+['"]\s*;?\s*$/.test(joined) ||
        /^\s*import\s+['"][^'"]+['"]\s*;?\s*$/.test(joined);
      const exportDone =
        /;\s*$/.test(line) ||
        (braceDepth === 0 && parenDepth === 0 && bracketDepth === 0 && idx > startIdx) ||
        !/=\s*[{([]?\s*$/.test(line);
      if (isImport ? importDone : exportDone) {
        return { statement: joined.trim(), endLine: idx };
      }
    }
    idx++;
  }

  return { statement: collected.join('\n').trim(), endLine: Math.min(idx, lines.length - 1) };
}

const ESM_START_RE =
  /^[ \t]*(?:import(?:\s+(?:type\s+)?(?:\*\s+as\b|\{|[A-Za-z_$][\w$]*\s*(?:,|from\b))|\s*['"])|export\s+(?:default\b|const\b|let\b|var\b|function\b|async\s+function\b|class\b|type\b|interface\b|\{|\*\s+(?:as\s+[A-Za-z_$][\w$]*\s+)?from\b))/;

/**
 * Extract all top-level ESM import / export statements outside fenced code blocks.
 */
export function extractEsmStatements(bodyText) {
  const { lines, inFence } = scanFencedCodeBlocks(bodyText);
  const statements = [];
  for (let i = 0; i < lines.length; i++) {
    if (inFence[i]) continue;
    if (ESM_START_RE.test(lines[i])) {
      const { statement, endLine } = readEsmStatement(lines, inFence, i);
      statements.push(statement);
      i = endLine;
    }
  }
  return statements;
}

/**
 * Deterministically split an MDX file into:
 * - `frontmatter`: raw frontmatter block (or null)
 * - `header`: exact frontmatter + leading import/export block (locked verbatim)
 * - `imports`: leading ESM statement strings
 * - `sections`: array of `{ heading, text }` split on `## ` headings strictly outside code fences
 */
export function splitMdxHeaderAndSections(text) {
  const norm = normalizeNewlines(text);
  const fm = extractFrontmatterBlock(norm);
  const fmEnd = fm ? fm.endIndex : 0;
  const afterFm = norm.slice(fmEnd);
  const { lines, inFence } = scanFencedCodeBlocks(afterFm);

  const imports = [];
  let cursor = 0;
  while (cursor < lines.length) {
    if (lines[cursor].trim() === '') {
      cursor++;
      continue;
    }
    if (!inFence[cursor] && ESM_START_RE.test(lines[cursor])) {
      const { statement, endLine } = readEsmStatement(lines, inFence, cursor);
      imports.push(statement);
      cursor = endLine + 1;
      continue;
    }
    break;
  }

  // Keep any blank lines right after the leading import block in `header`
  while (cursor < lines.length && lines[cursor].trim() === '') {
    cursor++;
  }

  const headerBodyLines = lines.slice(0, cursor);
  const header = (fm ? fm.rawBlock : '') + (headerBodyLines.length > 0 ? headerBodyLines.join('\n') + '\n' : '');

  const bodyLines = lines.slice(cursor);
  const bodyInFence = inFence.slice(cursor);

  const sections = [];
  let currentHeading = null;
  let currentLines = [];

  for (let i = 0; i < bodyLines.length; i++) {
    const line = bodyLines[i];
    if (!bodyInFence[i] && /^##\s+/.test(line)) {
      if (currentLines.length > 0 || currentHeading !== null) {
        sections.push({
          heading: currentHeading,
          text: currentLines.join('\n').trimEnd(),
        });
      }
      currentHeading = line.replace(/^##\s+/, '').trim();
      currentLines = [line];
    } else {
      currentLines.push(line);
    }
  }
  if (currentLines.length > 0 || currentHeading !== null) {
    sections.push({
      heading: currentHeading,
      text: currentLines.join('\n').trimEnd(),
    });
  }

  return {
    frontmatter: fm,
    header,
    imports,
    sections,
  };
}

// ---------------------------------------------------------------------------
// Inline code, MDX comments, JSX tags, MDX validity, headings, directives
// ---------------------------------------------------------------------------

/**
 * Replace fenced code blocks with whitespace placeholders of equal line count
 * so line offsets stay readable while fenced code is excluded from prose checks.
 */
function maskFencedCodeBlocks(text) {
  const { lines, inFence } = scanFencedCodeBlocks(text);
  return lines.map((line, idx) => (inFence[idx] ? '' : line)).join('\n');
}

/**
 * Extract CommonMark inline code spans (`...`, ``...``, etc.) outside fenced code
 * and return `{ maskedText, spans }`.
 */
function extractInlineCodeSpans(textWithoutFences) {
  const spans = [];
  let out = '';
  let i = 0;

  while (i < textWithoutFences.length) {
    if (textWithoutFences[i] === '`') {
      let tickLen = 0;
      while (textWithoutFences[i + tickLen] === '`') tickLen++;
      // Find matching closing run of exact tickLen (not crossing blank line)
      let j = i + tickLen;
      let foundEnd = -1;
      while (j < textWithoutFences.length) {
        if (textWithoutFences[j] === '\n' && textWithoutFences[j + 1] === '\n') break;
        if (textWithoutFences[j] === '`') {
          let closeLen = 0;
          while (textWithoutFences[j + closeLen] === '`') closeLen++;
          if (closeLen === tickLen) {
            foundEnd = j;
            break;
          }
          j += closeLen;
          continue;
        }
        j++;
      }
      if (foundEnd !== -1) {
        const rawInner = textWithoutFences.slice(i + tickLen, foundEnd);
        const normalized =
          rawInner.length >= 2 && rawInner.startsWith(' ') && rawInner.endsWith(' ') && rawInner.trim() !== ''
            ? rawInner.slice(1, -1)
            : rawInner;
        spans.push(normalized);
        out += ' ';
        i = foundEnd + tickLen;
        continue;
      }
      out += textWithoutFences.slice(i, i + tickLen);
      i += tickLen;
      continue;
    }
    out += textWithoutFences[i];
    i++;
  }

  return { maskedText: out, spans };
}

function extractMdxCommentsAndDraftNotes(text) {
  const comments = [];
  const questions = [];
  const masked = text.replace(/\{\/\*[\s\S]*?\*\/\}/g, (m) => {
    comments.push(m.replace(/\s+/g, ' ').trim());
    return ' ';
  });
  const qRe = /\[QUESTION FOR JASON:[^\]]*\]/g;
  for (const m of masked.matchAll(qRe)) {
    questions.push(m[0].replace(/\s+/g, ' ').trim());
  }
  return { maskedText: masked, comments, questions };
}

/**
 * Scan non-code, non-comment MDX for:
 * - JSX component tags (`<Component ...>`, `</Component>`, `<Component ... />`)
 * - HTML tags (`<a>`, `<img>`, etc.)
 * - Unescaped `<` (invalid MDX syntax like `<32` or `<= 0.60`)
 * - Unbalanced `{` / `}` braces
 */
const VOID_HTML_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

function normalizeTagRaw(raw) {
  return raw
    .replace(/\s+/g, ' ')
    .replace(/\s+>/g, '>')
    .replace(/\s*\/>/g, ' />')
    .trim();
}

export function scanMdxTagsAndValidity(textWithoutCodeOrComments) {
  const jsxTags = [];
  const htmlTags = [];
  const syntaxErrors = [];

  let i = 0;
  let braceDepth = 0;
  const s = textWithoutCodeOrComments;
  let maskedTags = '';

  const skipQuoted = (pos, quoteChar) => {
    pos++;
    while (pos < s.length) {
      if (s[pos] === '\\') {
        pos += 2;
        continue;
      }
      if (s[pos] === quoteChar) return pos + 1;
      pos++;
    }
    return -1;
  };

  const skipBraceExpr = (pos) => {
    // pos is at `{`; MDX inline expressions cannot span blank lines (paragraph breaks)
    let depth = 1;
    let p = pos + 1;
    while (p < s.length && depth > 0) {
      const ch = s[p];
      if (ch === '\n') {
        let k = p + 1;
        while (k < s.length && (s[k] === ' ' || s[k] === '\t')) k++;
        if (s[k] === '\n') return -1;
      }
      if (ch === "'" || ch === '"' || ch === '`') {
        const next = skipQuoted(p, ch);
        if (next === -1) return -1;
        p = next;
        continue;
      }
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
      p++;
    }
    return depth === 0 ? p : -1;
  };

  while (i < s.length) {
    const ch = s[i];
    if (ch === '\\' && i + 1 < s.length) {
      maskedTags += '  ';
      i += 2;
      continue;
    }

    if (ch === '{') {
      const end = skipBraceExpr(i);
      if (end === -1) {
        syntaxErrors.push(`Unbalanced '{' near: ${JSON.stringify(s.slice(i, i + 30))}`);
        braceDepth++;
        maskedTags += ' ';
        i++;
      } else {
        maskedTags += ' ';
        i = end;
      }
      continue;
    }

    if (ch === '}') {
      syntaxErrors.push(`Unexpected '}' near: ${JSON.stringify(s.slice(Math.max(0, i - 15), i + 15))}`);
      braceDepth--;
      maskedTags += ' ';
      i++;
      continue;
    }

    if (ch === '<') {
      // Autolink like <https://...> or <mailto:...>
      const autoMatch = s.slice(i).match(/^<(?:https?:\/\/|mailto:)[^\s<>]+>/i);
      if (autoMatch) {
        maskedTags += autoMatch[0];
        i += autoMatch[0].length;
        continue;
      }
      // Fragment <> or </>
      if (s.slice(i, i + 2) === '<>' || s.slice(i, i + 3) === '</>') {
        const frag = s.slice(i, i + 2) === '<>' ? '<>' : '</>';
        i += frag.length;
        maskedTags += ' ';
        continue;
      }
      // Tag opening or closing: </?TagName...
      const tagStart = s.slice(i).match(/^<(\/?)([A-Za-z][A-Za-z0-9.:_-]*)(?=[\s/>]|$)/);
      if (!tagStart) {
        syntaxErrors.push(`Unescaped '<' in MDX prose near: ${JSON.stringify(s.slice(i, i + 24))}`);
        maskedTags += ' ';
        i++;
        continue;
      }

      const isClosing = tagStart[1] === '/';
      const tagName = tagStart[2];
      let p = i + tagStart[0].length;
      let closed = false;
      let selfClosing = false;

      while (p < s.length) {
        const c = s[p];
        if (c === "'" || c === '"') {
          const next = skipQuoted(p, c);
          if (next === -1) break;
          p = next;
          continue;
        }
        if (c === '{') {
          const next = skipBraceExpr(p);
          if (next === -1) {
            syntaxErrors.push(`Unbalanced '{' inside <${tagName}> attribute`);
            break;
          }
          p = next;
          continue;
        }
        if (c === '/' && s[p + 1] === '>') {
          selfClosing = true;
          closed = true;
          p += 2;
          break;
        }
        if (c === '>') {
          closed = true;
          p++;
          break;
        }
        p++;
      }

      if (!closed) {
        syntaxErrors.push(`Unclosed tag <${isClosing ? '/' : ''}${tagName}>`);
        maskedTags += ' ';
        i += tagStart[0].length;
        continue;
      }

      const rawTag = s.slice(i, p);
      const isComponent = /^[A-Z]/.test(tagName) || tagName.includes('.');
      const info = {
        name: tagName,
        kind: isClosing ? 'close' : selfClosing ? 'self' : 'open',
        raw: rawTag,
      };
      if (isComponent) jsxTags.push(info);
      else htmlTags.push(info);

      maskedTags += ' ';
      i = p;
      continue;
    }

    maskedTags += ch;
    i++;
  }

  // Check JSX open/close balance
  const stack = [];
  for (const tag of jsxTags) {
    if (tag.kind === 'open') stack.push(tag.name);
    else if (tag.kind === 'close') {
      const top = stack.pop();
      if (top !== tag.name) {
        syntaxErrors.push(`Mismatched JSX closing tag </${tag.name}> (expected ${top ? `</${top}>` : 'none'})`);
      }
    }
  }
  if (stack.length > 0) {
    syntaxErrors.push(`Unclosed JSX component tag(s): ${stack.map((n) => `<${n}>`).join(', ')}`);
  }

  // Check non-void HTML open/close balance
  const htmlStack = [];
  for (const tag of htmlTags) {
    const lower = tag.name.toLowerCase();
    if (VOID_HTML_TAGS.has(lower)) continue;
    if (tag.kind === 'open') htmlStack.push(lower);
    else if (tag.kind === 'close') {
      const top = htmlStack.pop();
      if (top !== lower) {
        syntaxErrors.push(`Mismatched HTML closing tag </${tag.name}> (expected ${top ? `</${top}>` : 'none'})`);
      }
    }
  }
  if (htmlStack.length > 0) {
    syntaxErrors.push(`Unclosed HTML tag(s): ${htmlStack.map((n) => `<${n}>`).join(', ')}`);
  }

  return { jsxTags, htmlTags, syntaxErrors, maskedTags, braceDepth };
}

function extractH2Headings(textWithoutFences) {
  const headings = [];
  for (const line of textWithoutFences.split('\n')) {
    const m = line.match(/^(#{1,6})\s+(.+?)\s*$/);
    if (m && m[1].length === 2) {
      headings.push(m[2]);
    }
  }
  return headings;
}

function extractDirectives(textWithoutCode) {
  const directives = [];
  const stack = [];
  const errors = [];
  for (const line of textWithoutCode.split('\n')) {
    const open = line.match(/^[ \t]*:::\s*([A-Za-z][A-Za-z0-9_-]*)(?:\[[^\]]*\])?(?:\s+.*)?$/);
    if (open) {
      directives.push(line.trim());
      stack.push(open[1]);
      continue;
    }
    if (/^[ \t]*:::\s*$/.test(line)) {
      if (stack.length === 0) {
        errors.push('Unmatched closing ":::" directive');
      } else {
        stack.pop();
      }
    }
  }
  if (stack.length > 0) {
    errors.push(`Unclosed ":::" directive(s): ${stack.join(', ')}`);
  }
  return { directives, errors };
}

function extractFootnotes(textWithoutCode) {
  const defs = [];
  const refs = [];
  const lines = textWithoutCode.split('\n');
  for (const line of lines) {
    const defMatch = line.match(/^[ \t]{0,3}\[\^([^\]]+)\]:/);
    if (defMatch) {
      defs.push(defMatch[1]);
      const rest = line.slice(defMatch[0].length);
      for (const m of rest.matchAll(/\[\^([^\]]+)\](?!:)/g)) {
        refs.push(m[1]);
      }
    } else {
      for (const m of line.matchAll(/\[\^([^\]]+)\](?!:)/g)) {
        refs.push(m[1]);
      }
    }
  }
  return { refs, defs };
}

function extractLinksAndImages(textWithoutCode, htmlTags) {
  const links = [];
  const images = [];

  // Inline images ![alt](url "title")
  for (const m of textWithoutCode.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g)) {
    images.push(m[1]);
  }
  // Inline links [text](url "title") (avoiding images)
  for (const m of textWithoutCode.matchAll(/(?<!!)\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g)) {
    links.push(m[1]);
  }
  // Reference definitions [id]: url (not footnote defs)
  for (const m of textWithoutCode.matchAll(/^[ \t]{0,3}\[(?!\^)([^\]]+)\]:\s*<?([^\s>]+)>?/gm)) {
    links.push(m[2]);
  }
  // HTML <a href="..."> and <img src="...">
  for (const tag of htmlTags) {
    if (tag.name.toLowerCase() === 'a') {
      const href = tag.raw.match(/\bhref\s*=\s*["']([^"']+)["']/i);
      if (href) links.push(href[1]);
    } else if (tag.name.toLowerCase() === 'img') {
      const src = tag.raw.match(/\bsrc\s*=\s*["']([^"']+)["']/i);
      if (src) images.push(src[1]);
    }
  }

  return { links, images };
}

// ---------------------------------------------------------------------------
// Markdown pipe table extraction (cell-by-cell normalised)
// ---------------------------------------------------------------------------

function splitPipeRow(line) {
  const trimmed = line.trim();
  let inner = trimmed;
  if (inner.startsWith('|')) inner = inner.slice(1);
  if (inner.endsWith('|')) inner = inner.slice(0, -1);

  const cells = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '\\' && i + 1 < inner.length) {
      cur += ch + inner[i + 1];
      i++;
      continue;
    }
    if (ch === '`') inCode = !inCode;
    if (ch === '|' && !inCode) {
      cells.push(cur.replace(/\s+/g, ' ').trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.replace(/\s+/g, ' ').trim());
  return cells;
}

function isSeparatorRow(line) {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false;
  const cells = splitPipeRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

export function extractMarkdownTables(textWithoutFences) {
  const lines = textWithoutFences.split('\n');
  const tables = [];

  for (let i = 0; i < lines.length - 1; i++) {
    if (lines[i].includes('|') && isSeparatorRow(lines[i + 1])) {
      const header = splitPipeRow(lines[i]);
      const sep = splitPipeRow(lines[i + 1]);
      if (header.length !== sep.length || header.length === 0) continue;

      const rows = [header];
      let j = i + 2;
      while (j < lines.length && lines[j].trim() !== '' && lines[j].includes('|')) {
        rows.push(splitPipeRow(lines[j]));
        j++;
      }
      tables.push({ rows });
      i = j - 1;
    }
  }

  return tables;
}

// ---------------------------------------------------------------------------
// Atomic technical identifiers & quantitative tokens
// ---------------------------------------------------------------------------

function normalizeQuantToken(tok) {
  let s = tok.trim();
  // Normalise thousands commas inside digits (15,812 -> 15812)
  s = s.replace(/(?<=\d),(?=\d{3}(?:\b|[.,%/\-–xMKB]))/g, '');
  // Normalise ratio slash spacing (826 / 829 -> 826/829)
  s = s.replace(/\s*\/\s*/g, '/');
  // Normalise en-dash/em-dash ranges (140–200 -> 140-200)
  s = s.replace(/[–—]/g, '-');
  return s;
}

function isAtomicTechnicalId(tok) {
  if (tok.includes('_')) return true;
  if (tok.includes('/')) return /\d/.test(tok) || /[A-Z]/.test(tok);
  if (tok.includes('-')) {
    // Exclude ordinary lowercase/Title-case English hyphenated compounds (cross-encoder, Pure-Rust, etc.)
    // Include if it has digits or uppercase acronym segment (AVX-512, i5-11500T, Ettin-32M, Char-CNN, ModernBERT-base)
    return /\d/.test(tok) || /[A-Z]{2,}/.test(tok);
  }
  if (tok.includes('.')) {
    return /^[A-Za-z]+\d+(?:\.\d+)+$/.test(tok);
  }
  // Standalone letter+digit alphanumeric codes like E3, M5, x86, fp32, int8, INT8, v1, v24, p0, base64
  return /^[A-Za-z]+[0-9][A-Za-z0-9]*$/.test(tok);
}

/**
 * Extract atomic technical identifiers and normalised quantitative tokens
 * from non-code, non-tag prose.
 */
export function extractTechnicalAndQuantTokens(proseText) {
  let text = proseText;
  // Strip Markdown URLs [text](url) -> [text], ![alt](url) -> ![alt], ref defs [id]: url
  text = text.replace(/(!?\[[^\]]*\])\(\s*<?[^)\s>]+>?(?:\s+["'][^"']*["'])?\s*\)/g, '$1');
  text = text.replace(/^[ \t]{0,3}\[(?!\^)([^\]]+)\]:\s*<?[^\s>]+>?.*$/gm, '');
  // Strip footnote markers [^n] and defs [^n]:
  text = text.replace(/\[\^[^\]]+\]:?/g, ' ');
  // Strip Markdown structural list ordinals at line start (e.g. "1. Item")
  text = text.replace(/^[ \t]*\d+[.)][ \t]+/gm, '');
  // Strip Markdown heading prefixes (e.g. "## ")
  text = text.replace(/^[ \t]*#{1,6}[ \t]+/gm, '');

  const techIds = [];
  // 1. Atomic technical identifiers starting with a letter
  text = text.replace(/\b([A-Za-z][A-Za-z0-9]*(?:[-_/.][A-Za-z0-9]+)*)\b/g, (match) => {
    if (isAtomicTechnicalId(match)) {
      techIds.push(match);
      return ' ';
    }
    return match;
  });

  // 2. Quantitative tokens (ratios, ranges, scientific notation, percentages, currency, multipliers, counts)
  const quantTokens = [];
  const NUM = '(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?(?:[eE][+-]?\\d+)?';
  const SUFFIX = '(?:%|pp|x|GiB|MiB|KiB|MB|GB|KB|k|M|B|ms|ns|us|s)?';
  const ATOM = `[~$+-]?${NUM}${SUFFIX}`;
  const quantRe = new RegExp(
    `(?:^|(?<=[\\s(\\[{"'«>:=~*_]))(${ATOM}(?:\\s*\\/\\s*${ATOM}|[–—-]${ATOM})?)(?=$|[\\s)\\]}.,"'!?:;«<*_]|-[A-Za-z\\s])`,
    'g',
  );

  for (const m of text.matchAll(quantRe)) {
    const raw = m[1];
    quantTokens.push(normalizeQuantToken(raw));
  }

  return { techIds, quantTokens };
}

// ---------------------------------------------------------------------------
// Multiset comparison helpers
// ---------------------------------------------------------------------------

function toCounts(items) {
  const map = new Map();
  for (const item of items) {
    map.set(item, (map.get(item) ?? 0) + 1);
  }
  return map;
}

function normalizeTechId(tok) {
  return tok.length > 0 ? tok[0].toLowerCase() + tok.slice(1) : tok;
}

function isRepeatableNamedToken(key) {
  const trimmed = key.trim();
  if (!/[A-Za-z]/.test(trimmed)) return false;
  if (/^[+~<>=$@0-9.-]/.test(trimmed)) return false;
  if (/\s=\s*[+~<>=$@0-9.-]/.test(trimmed)) return false;
  return true;
}

function diffMultisets(origItems, candItems, { checkExtras = true, allowRepeatedNamed = false } = {}) {
  const orig = toCounts(origItems);
  const cand = toCounts(candItems);
  const missing = [];
  const extra = [];

  for (const [key, count] of orig) {
    const got = cand.get(key) ?? 0;
    if (got < count) {
      missing.push({ value: key, expected: count, actual: got });
    }
  }
  if (checkExtras) {
    for (const [key, count] of cand) {
      const exp = orig.get(key) ?? 0;
      if (count > exp) {
        if (allowRepeatedNamed && exp > 0 && isRepeatableNamedToken(key)) continue;
        extra.push({ value: key, expected: exp, actual: count });
      }
    }
  }
  return { missing, extra };
}

function formatDiffSummary(label, diff) {
  const parts = [];
  if (diff.missing.length > 0) {
    parts.push(
      `missing ${label}: ${diff.missing.map((d) => `${JSON.stringify(d.value)} (${d.actual}/${d.expected})`).join(', ')}`,
    );
  }
  if (diff.extra.length > 0) {
    parts.push(
      `unexpected ${label}: ${diff.extra.map((d) => `${JSON.stringify(d.value)} (${d.actual}/${d.expected})`).join(', ')}`,
    );
  }
  return parts;
}

// ---------------------------------------------------------------------------
// Main deterministic parity check
// ---------------------------------------------------------------------------

function extractBodyWithoutFrontmatter(text) {
  const norm = normalizeNewlines(text);
  const fm = extractFrontmatterBlock(norm);
  return { norm, fm, body: fm ? norm.slice(fm.endIndex) : norm };
}

export function checkParity(originalText, candidateText, options = {}) {
  const { allowFrontmatterDiff = false, schema = 'article', isSection = false } = options;

  const errors = [];
  const warnings = [];

  const origParsed = extractBodyWithoutFrontmatter(originalText);
  const candParsed = extractBodyWithoutFrontmatter(candidateText);

  // 1. Frontmatter parity & schema validation
  if (!isSection) {
    if (origParsed.fm && !candParsed.fm) {
      errors.push({ check: 'frontmatter', message: 'Candidate is missing YAML frontmatter block' });
    } else if (!allowFrontmatterDiff) {
      const origFm = origParsed.fm ? origParsed.fm.yaml.trim() : '';
      const candFm = candParsed.fm ? candParsed.fm.yaml.trim() : '';
      if (origFm !== candFm) {
        errors.push({ check: 'frontmatter', message: 'Frontmatter YAML block differs from original' });
      }
    }
    if (schema !== 'none' && candParsed.fm) {
      const schemaRes = validateFrontmatterSchema(candParsed.fm.yaml, schema);
      for (const err of schemaRes.errors) {
        errors.push({ check: 'frontmatter-schema', message: err });
      }
    } else if (schema !== 'none' && !candParsed.fm) {
      errors.push({ check: 'frontmatter-schema', message: `Missing frontmatter required for schema "${schema}"` });
    }
  }

  // 2. ESM import / export statements outside code fences
  const origImports = extractEsmStatements(origParsed.body);
  const candImports = extractEsmStatements(candParsed.body);
  const importDiff = diffMultisets(origImports, candImports);
  for (const msg of formatDiffSummary('import/export statement', importDiff)) {
    errors.push({ check: 'imports', message: msg });
  }

  // 3. Fenced code blocks
  const origFences = scanFencedCodeBlocks(origParsed.body).blocks;
  const candFences = scanFencedCodeBlocks(candParsed.body).blocks;
  if (candFences.some((b) => b.unclosed)) {
    errors.push({ check: 'code-fences', message: 'Candidate contains an unclosed fenced code block' });
  }
  if (origFences.length !== candFences.length) {
    errors.push({
      check: 'code-fences',
      message: `Fenced code block count changed (${origFences.length} -> ${candFences.length})`,
    });
  } else {
    for (let i = 0; i < origFences.length; i++) {
      if (origFences[i].info !== candFences[i].info) {
        errors.push({
          check: 'code-fences',
          message: `Code block #${i + 1} info/meta changed (${JSON.stringify(origFences[i].info)} -> ${JSON.stringify(candFences[i].info)})`,
        });
      }
      if (origFences[i].body !== candFences[i].body) {
        errors.push({
          check: 'code-fences',
          message: `Code block #${i + 1} body was modified`,
        });
      }
    }
  }

  // Mask fenced code blocks for prose/JSX/table checks
  const origNoFence = maskFencedCodeBlocks(origParsed.body);
  const candNoFence = maskFencedCodeBlocks(candParsed.body);

  // 4. H2 headings
  const origH2 = extractH2Headings(origNoFence);
  const candH2 = extractH2Headings(candNoFence);
  if (origH2.length !== candH2.length) {
    errors.push({
      check: 'headings',
      message: `h2 (##) heading count changed (${origH2.length} -> ${candH2.length})`,
    });
  }

  // 5. Markdown tables (cell-by-cell)
  const origTables = extractMarkdownTables(origNoFence);
  const candTables = extractMarkdownTables(candNoFence);
  if (origTables.length !== candTables.length) {
    errors.push({
      check: 'tables',
      message: `Markdown table count changed (${origTables.length} -> ${candTables.length})`,
    });
  } else {
    for (let t = 0; t < origTables.length; t++) {
      const ot = origTables[t];
      const ct = candTables[t];
      if (ot.rows.length !== ct.rows.length) {
        errors.push({
          check: 'tables',
          message: `Table #${t + 1} row count changed (${ot.rows.length} -> ${ct.rows.length})`,
        });
        continue;
      }
      for (let r = 0; r < ot.rows.length; r++) {
        if (ot.rows[r].length !== ct.rows[r].length) {
          errors.push({
            check: 'tables',
            message: `Table #${t + 1} row ${r + 1} column count changed (${ot.rows[r].length} -> ${ct.rows[r].length})`,
          });
          continue;
        }
        for (let c = 0; c < ot.rows[r].length; c++) {
          if (ot.rows[r][c] !== ct.rows[r][c]) {
            errors.push({
              check: 'tables',
              message: `Table #${t + 1} row ${r + 1} col ${c + 1} changed (${JSON.stringify(ot.rows[r][c])} -> ${JSON.stringify(ct.rows[r][c])})`,
            });
          }
        }
      }
    }
  }

  // 6. Inline code, comments, [QUESTION FOR JASON: ...], JSX tags & MDX validity
  const origInline = extractInlineCodeSpans(origNoFence);
  const candInline = extractInlineCodeSpans(candNoFence);
  const inlineDiff = diffMultisets(origInline.spans, candInline.spans, { allowRepeatedNamed: true });
  for (const msg of formatDiffSummary('inline code span', inlineDiff)) {
    errors.push({ check: 'inline-code', message: msg });
  }

  const origMeta = extractMdxCommentsAndDraftNotes(origInline.maskedText);
  const candMeta = extractMdxCommentsAndDraftNotes(candInline.maskedText);

  const commentDiff = diffMultisets(origMeta.comments, candMeta.comments);
  for (const msg of formatDiffSummary('MDX comment', commentDiff)) {
    errors.push({ check: 'comments', message: msg });
  }
  const questionDiff = diffMultisets(origMeta.questions, candMeta.questions);
  for (const msg of formatDiffSummary('[QUESTION FOR JASON] marker', questionDiff)) {
    errors.push({ check: 'draft-questions', message: msg });
  }

  const origMdx = scanMdxTagsAndValidity(origMeta.maskedText);
  const candMdx = scanMdxTagsAndValidity(candMeta.maskedText);

  for (const err of candMdx.syntaxErrors) {
    errors.push({ check: 'mdx-validity', message: err });
  }

  const jsxSig = (t) => (t.kind === 'close' ? `${t.kind}:${t.name}` : `${t.kind}:${normalizeTagRaw(t.raw)}`);
  const jsxDiff = diffMultisets(origMdx.jsxTags.map(jsxSig), candMdx.jsxTags.map(jsxSig));
  for (const msg of formatDiffSummary('JSX component tag', jsxDiff)) {
    errors.push({ check: 'jsx-tags', message: msg });
  }

  // 7. Links & images
  const origLinks = extractLinksAndImages(origMeta.maskedText, origMdx.htmlTags);
  const candLinks = extractLinksAndImages(candMeta.maskedText, candMdx.htmlTags);
  for (const msg of formatDiffSummary('link URL', diffMultisets(origLinks.links, candLinks.links))) {
    errors.push({ check: 'links', message: msg });
  }
  for (const msg of formatDiffSummary('image URL', diffMultisets(origLinks.images, candLinks.images))) {
    errors.push({ check: 'images', message: msg });
  }

  // 8. Container directives :::
  const origDirs = extractDirectives(origMeta.maskedText);
  const candDirs = extractDirectives(candMeta.maskedText);
  for (const err of candDirs.errors) {
    errors.push({ check: 'directives', message: err });
  }
  for (const msg of formatDiffSummary('callout directive', diffMultisets(origDirs.directives, candDirs.directives))) {
    errors.push({ check: 'directives', message: msg });
  }

  // 9. Footnotes / sidenotes [^n]
  const origNotes = extractFootnotes(origMeta.maskedText);
  const candNotes = extractFootnotes(candMeta.maskedText);
  for (const msg of formatDiffSummary('footnote reference', diffMultisets(origNotes.refs, candNotes.refs))) {
    errors.push({ check: 'sidenotes', message: msg });
  }
  for (const msg of formatDiffSummary('footnote definition', diffMultisets(origNotes.defs, candNotes.defs))) {
    errors.push({ check: 'sidenotes', message: msg });
  }
  if (!isSection) {
    const refSet = new Set(candNotes.refs);
    const defSet = new Set(candNotes.defs);
    for (const r of refSet) {
      if (!defSet.has(r)) errors.push({ check: 'sidenotes', message: `Footnote [^${r}] has no matching definition` });
    }
    for (const d of defSet) {
      if (!refSet.has(d))
        errors.push({ check: 'sidenotes', message: `Footnote definition [^${d}]: is never referenced` });
    }
  }

  // 10. Atomic technical identifiers & quantitative tokens
  const origTokens = extractTechnicalAndQuantTokens(origMdx.maskedTags);
  const candTokens = extractTechnicalAndQuantTokens(candMdx.maskedTags);

  const techDiff = diffMultisets(origTokens.techIds.map(normalizeTechId), candTokens.techIds.map(normalizeTechId), {
    allowRepeatedNamed: true,
  });
  for (const msg of formatDiffSummary('technical identifier', techDiff)) {
    errors.push({ check: 'technical-ids', message: msg });
  }

  const quantDiff = diffMultisets(origTokens.quantTokens, candTokens.quantTokens);
  for (const msg of formatDiffSummary('quantitative token', quantDiff)) {
    errors.push({ check: 'numbers', message: msg });
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    stats: {
      origH2Count: origH2.length,
      candH2Count: candH2.length,
      origFenceCount: origFences.length,
      origTableCount: origTables.length,
      origInlineCodeCount: origInline.spans.length,
      origTechIdCount: origTokens.techIds.length,
      origQuantCount: origTokens.quantTokens.length,
      origJsxTagCount: origMdx.jsxTags.length,
    },
  };
}

// ---------------------------------------------------------------------------
// Optional non-blocking slop_tells.py telemetry
// ---------------------------------------------------------------------------

export function runSlopTells(origPath, candPath) {
  if (!existsSync(SLOP_SCRIPT)) return null;
  try {
    const readOne = (filePath) => {
      const out = execFileSync('python3', ['-I', SLOP_SCRIPT, '--json', filePath], {
        encoding: 'utf8',
        timeout: 15_000,
      });
      const parsed = JSON.parse(out);
      const firstKey = Object.keys(parsed)[0];
      return parsed[firstKey];
    };
    return {
      original: readOne(origPath),
      candidate: readOne(candPath),
    };
  } catch (err) {
    return { error: err.message };
  }
}

// ---------------------------------------------------------------------------
// CLI entrypoint
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = {
    json: false,
    allowFrontmatterDiff: false,
    schema: 'article',
    slop: false,
    files: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--allow-frontmatter-diff') opts.allowFrontmatterDiff = true;
    else if (arg === '--slop') opts.slop = true;
    else if (arg === '--schema') {
      const val = argv[++i];
      if (!val || val.startsWith('--')) throw new Error('--schema requires a value (article|project|none)');
      opts.schema = val;
    } else if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown flag: ${arg}`);
    } else {
      opts.files.push(arg);
    }
  }
  return opts;
}

export async function runCli(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (opts.help || opts.files.length !== 2) {
    const usage =
      'Usage: node scripts/prose-parity.mjs <original.mdx> <candidate.mdx> [--json] [--allow-frontmatter-diff] [--schema article|project|none] [--slop]';
    if (opts.help) {
      console.log(usage);
      return 0;
    }
    console.error(usage);
    return 1;
  }

  const [origPath, candPath] = opts.files;
  const [origText, candText] = await Promise.all([readFile(origPath, 'utf8'), readFile(candPath, 'utf8')]);
  const result = checkParity(origText, candText, {
    allowFrontmatterDiff: opts.allowFrontmatterDiff,
    schema: opts.schema,
  });

  const slop = opts.slop ? runSlopTells(origPath, candPath) : null;
  if (slop) result.slop = slop;

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    const status = result.ok ? 'PASS' : 'FAIL';
    console.log(
      `prose-parity: ${status} (${result.errors.length} error${result.errors.length === 1 ? '' : 's'}) — ` +
        `${result.stats.origH2Count} h2, ${result.stats.origTableCount} tables, ` +
        `${result.stats.origFenceCount} fences, ${result.stats.origInlineCodeCount} inline-code, ` +
        `${result.stats.origTechIdCount} tech-ids, ${result.stats.origQuantCount} numbers`,
    );
    for (const err of result.errors) {
      console.error(`  FAIL [${err.check}] ${err.message}`);
    }
    if (slop && !slop.error && slop.original?.features && slop.candidate?.features) {
      const a = slop.original.features;
      const b = slop.candidate.features;
      console.log(
        `slop_tells (non-blocking): words ${a.words}->${b.words}, ` +
          `sent_len_cv ${a.sent_len_cv}->${b.sent_len_cv}, ` +
          `short_sent_share ${a.short_sent_share}->${b.short_sent_share}, ` +
          `ai_vocab_per1k ${a.ai_vocab_per1k}->${b.ai_vocab_per1k}, ` +
          `numbers_per1k ${a.numbers_per1k}->${b.numbers_per1k}`,
      );
    } else if (slop?.error) {
      console.warn(`slop_tells skipped: ${slop.error}`);
    }
  }

  return result.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const code = await runCli();
    process.exit(code);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
