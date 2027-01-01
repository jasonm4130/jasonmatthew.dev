#!/usr/bin/env node
/**
 * Two-stage MDX prose polish runner:
 *   Stage 1: Local Gemma 4 (26B-A4B 8-bit MLX via oMLX http://127.0.0.1:8000)
 *            simplifies section prose while locking frontmatter/imports.
 *   Stage 2: Deterministic parity checker (scripts/prose-parity.mjs) +
 *            1 automatic repair retry on section parity failure.
 *   Stage 3: Frontier Claude Opus 5.6 confirmation gate (`claude -p --model claude-opus-5-6`)
 *            audits original vs Gemma 4 (+ optional fact-sheet.md) and produces
 *            confirmed final MDX only on PASS / PASS WITH FIXES + parity pass.
 *
 * Pure Node ESM with zero external dependencies.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  checkParity,
  parseYamlSubset,
  runSlopTells,
  scanFencedCodeBlocks,
  splitMdxHeaderAndSections,
} from './prose-parity.mjs';

export const DEFAULT_OMLX_URL = 'http://127.0.0.1:8000';
export const PREFERRED_MODELS = ['mlx-community--gemma-4-26b-a4b-it-8bit', 'mlx-community/gemma-4-26b-a4b-it-8bit'];
export const OPUS_MODEL = 'claude-opus-5-6';

const THOUGHT_BLOCK_RE = /<\|channel>thought[\s\S]*?<channel\|>|<think>[\s\S]*?<\/think>/g;
const UNCLOSED_THOUGHT_RE = /<\|channel>thought|<think>/;

// ---------------------------------------------------------------------------
// Prompts grounded in docs/design-system.md, .claude/rules/content.md, memory.md
// ---------------------------------------------------------------------------

export const STAGE1_SYSTEM_PROMPT = `You are a careful technical copy-editor polishing one section of an MDX engineering blog post for Jason Matthew (Brisbane, Australia).

Voice & Style Rules:
- Crisp, direct engineering prose in Australian English (optimise, generalise, colour, behaviour, normalise, serialise, visualise, realise, analyse).
- Active voice and short, varied sentences: mix punchy 3-8 word statements with clear longer explanations. Break monotonous 12-18 word sentence runs.
- Cut AI-prose padding and puffery ("it's worth noting", "not just X, but also Y", "delve", "tapestry", "testament", "pivotal", "seamless", "leverage", "crucial", "moreover", "furthermore"). Prefer periods, colons, or parentheses over stacked em-dashes.
- Keep headings (## / ###) as flat, specific claims — never gimmick or clickbait headings.
- Keep :::note[...] callouts and [^n] sidenotes rare and intact; do not invent new callouts or remove existing ones.

Non-Negotiable Fidelity Rules:
- NEVER alter, round, drop, or invent any number, percentage, latency, byte size, hash, model name, dataset name, URL, or \`inline code\` token.
- Keep existing digits and word-numbers in their original form (do NOT convert "three" <-> "3" or "15,812" <-> "15812" or "826 / 829" <-> "826 of 829").
- NEVER soften or exaggerate caveats (e.g. CANDIDATE, NOT FROZEN, non-equivalence, sample limits, hardware scope).
- NEVER make Jason sound unsure of what he built, and NEVER invent unverified rationale.
- Preserve ALL Markdown tables (exact cell values), fenced code blocks (exact info strings, Expressive Code metadata, and body), JSX components (<ChartName>...</ChartName> and captions), links/images, :::note blocks, [^n] footnotes, MDX comments {/* ... */}, and [QUESTION FOR JASON: ...] markers verbatim.
- Preserve valid MDX syntax: keep &lt; escapes (never emit raw < before digits or operators like <32 or <= 0.60 outside backticks) and balanced { } braces.
- Output ONLY the revised section MDX with no preamble, explanation, or wrapping code fence.`;

export function buildSectionUserPrompt({ title, excerpt, sectionHeading, sectionText }) {
  const ctx = [
    title ? `Article title (read-only context): ${title}` : null,
    excerpt ? `Article excerpt (read-only context): ${excerpt}` : null,
    sectionHeading ? `Section heading: ## ${sectionHeading}` : 'Section: Opening intro (no ## heading)',
  ]
    .filter(Boolean)
    .join('\n');

  return `${ctx}

Revise the prose in the section below for clarity, directness, and Australian English while preserving every number, technical identifier, table, code fence, JSX tag, directive, and caveat verbatim.

<<<SECTION_MDX>>>
${sectionText}
<<<END_SECTION_MDX>>>`;
}

export function buildRepairUserPrompt({ originalSection, firstAttempt, parityErrors }) {
  const errList = parityErrors.map((e, idx) => `${idx + 1}. [${e.check}] ${e.message}`).join('\n');
  return `Your previous rewrite failed deterministic parity checks against the original MDX section. Fix ONLY the parity violations listed below while keeping your prose tightening. Output ONLY the repaired section MDX.

Parity violations to fix:
${errList}

Original section MDX:
<<<ORIGINAL_SECTION>>>
${originalSection}
<<<END_ORIGINAL_SECTION>>>

Your previous attempt:
<<<PREVIOUS_ATTEMPT>>>
${firstAttempt}
<<<END_PREVIOUS_ATTEMPT>>>`;
}

export function buildOpusAuditPrompt({ originalText, gemmaText, parityReport, slopTelemetry, factSheetText }) {
  const paritySummary = parityReport.ok
    ? `PASS (0 errors) — ${parityReport.stats.origH2Count} h2, ${parityReport.stats.origTableCount} tables, ${parityReport.stats.origFenceCount} fences, ${parityReport.stats.origQuantCount} numbers`
    : `FAIL (${parityReport.errors.length} errors):\n${parityReport.errors.map((e) => `- [${e.check}] ${e.message}`).join('\n')}`;

  const slopBlock =
    slopTelemetry && !slopTelemetry.error && slopTelemetry.original?.features && slopTelemetry.candidate?.features
      ? JSON.stringify(
          {
            original: slopTelemetry.original.features,
            gemma4: slopTelemetry.candidate.features,
          },
          null,
          2,
        )
      : 'Unavailable';

  return `You are the Stage 3 frontier confirmation gate for Jason Matthew's blog (jasonmatthew.dev).
Audit the Gemma 4 simplified MDX draft against the original MDX draft${factSheetText ? ' and the verified fact-sheet.md' : ''}.

House Voice & Design-System Contract:
- Australian English (optimise, generalise, behaviour, normalise, etc.).
- Short, varied sentences; flat-claim headings; no AI puffery or stacked em-dashes.
- Never make Jason sound unsure of what he built; never invent rationale or soften caveats (e.g. CANDIDATE, NOT FROZEN, non-equivalence, hardware scope).
- Every number, ratio, unit, table cell, code block, Expressive Code meta string, JSX tag, :::note, [^n] sidenote, frontmatter YAML, and import statement must match the original (and fact-sheet.md when supplied).
- Keep valid MDX syntax (&lt;32 etc., balanced braces).

Mechanical Parity Report (Original vs Gemma 4):
${paritySummary}

slop_tells.py Telemetry (non-blocking):
${slopBlock}

${factSheetText ? `Verified Fact Sheet:\n<<<FACT_SHEET>>>\n${factSheetText}\n<<<END_FACT_SHEET>>>\n` : ''}
Original MDX:
<<<ORIGINAL_MDX>>>
${originalText}
<<<END_ORIGINAL_MDX>>>

Gemma 4 Draft MDX:
<<<GEMMA4_MDX>>>
${gemmaText}
<<<END_GEMMA4_MDX>>>

Respond using EXACTLY this structure:

## Verdict
PASS | PASS WITH FIXES | FAIL

## Technical & Voice Audit
- Concise bullets/table of any lost, softened, or hallucinated numbers, claims, table cells, code invariants, caveats, or voice issues (and fixes applied when PASS WITH FIXES).

<<<FINAL_MDX>>>
<complete final MDX document — omit or leave empty only if Verdict is FAIL>
<<<END_FINAL_MDX>>>`;
}

// ---------------------------------------------------------------------------
// Response normalization, thinking-leak guard, and Opus output parser
// ---------------------------------------------------------------------------

export function sanitizeModelResponse(rawContent, { originalSection = '', think = false, reasoningText = '' } = {}) {
  let content = String(rawContent ?? '');
  let thinkingLeaked = false;

  if (!think) {
    if (typeof reasoningText === 'string' && reasoningText.trim().length > 0) {
      thinkingLeaked = true;
    }
    if (THOUGHT_BLOCK_RE.test(content)) {
      thinkingLeaked = true;
      content = content.replace(THOUGHT_BLOCK_RE, '');
    }
    if (UNCLOSED_THOUGHT_RE.test(content)) {
      throw new Error('Unclosed thinking block leaked into Gemma 4 output while thinking is disabled');
    }
  }

  content = content.replace(/\r\n/g, '\n').trim();

  // Strip outer sentinel echo if the model echoed <<<SECTION_MDX>>>
  const sentinelMatch = content.match(/^<<<SECTION_MDX>>>\s*\n([\s\S]*?)\n<<<END_SECTION_MDX>>>$/);
  if (sentinelMatch) {
    content = sentinelMatch[1].trim();
  }

  // Unwrap accidental markdown wrapper fence ONLY if original section didn't open with a fence
  // and the entire response is enclosed in a single outer fence.
  const origStartsWithFence = /^[ \t]{0,3}(`{3,}|~{3,})/.test(originalSection.trimStart());
  if (!origStartsWithFence) {
    const lines = content.split('\n');
    const firstFence = lines[0]?.match(/^[ \t]*(`{3,})(?:mdx|markdown|md)?[ \t]*$/i);
    const lastFence = lines.length >= 2 ? lines[lines.length - 1]?.match(/^[ \t]*(`{3,})[ \t]*$/) : null;
    if (firstFence && lastFence && lastFence[1].length >= firstFence[1].length) {
      const inner = lines.slice(1, -1).join('\n');
      const { blocks } = scanFencedCodeBlocks(content);
      if (blocks.length === 1 && blocks[0].startLine === 0 && blocks[0].endLine === lines.length - 1) {
        content = inner.trim();
      }
    }
  }

  if (!content) {
    throw new Error(
      thinkingLeaked
        ? 'Gemma 4 emitted only thinking/reasoning tokens with empty prose output'
        : 'Gemma 4 returned empty section content',
    );
  }

  return { content, thinkingLeaked };
}

export function parseOpusResponse(stdout) {
  const norm = String(stdout ?? '').replace(/\r\n/g, '\n');
  const verdictMatch = norm.match(/##\s*Verdict\s*\n+\s*(PASS WITH FIXES|PASS|FAIL)\b/i);
  const verdict = verdictMatch ? verdictMatch[1].toUpperCase() : null;

  const auditMatch = norm.match(/##\s*Technical\s*&\s*Voice\s*Audit\s*\n([\s\S]*?)(?=<<<FINAL_MDX>>>|$)/i);
  const audit = auditMatch ? auditMatch[1].trim() : '';

  const mdxMatch = norm.match(/<<<FINAL_MDX>>>\s*\n([\s\S]*?)\n?<<<END_FINAL_MDX>>>/);
  const finalMdx = mdxMatch ? mdxMatch[1].trim() : null;

  return { verdict, audit, finalMdx, raw: norm };
}

// ---------------------------------------------------------------------------
// oMLX HTTP client & dynamic model resolution
// ---------------------------------------------------------------------------

export async function resolveModelId(baseUrl, requestedModel, fetchImpl = globalThis.fetch) {
  if (requestedModel) return requestedModel;
  const url = `${baseUrl.replace(/\/+$/, '')}/v1/models`;
  const res = await fetchImpl(url, { method: 'GET' });
  if (!res.ok) {
    throw new Error(`Failed to query oMLX models at ${url}: HTTP ${res.status}`);
  }
  const payload = await res.json();
  const ids = (payload?.data ?? []).map((m) => m.id).filter(Boolean);

  for (const preferred of PREFERRED_MODELS) {
    if (ids.includes(preferred)) return preferred;
  }
  const fuzzy = ids.find((id) => /gemma-4-26b-a4b-it-8bit/i.test(id));
  if (fuzzy) return fuzzy;

  throw new Error(
    `Could not find Gemma 4 26B-A4B 8-bit in ${url} (found: ${ids.length ? ids.join(', ') : 'none'}). Pass --model <id> to override.`,
  );
}

async function callOmlxChat({
  baseUrl,
  modelId,
  messages,
  temperature,
  maxTokens,
  think,
  fetchImpl = globalThis.fetch,
}) {
  const endpoint = `${baseUrl.replace(/\/+$/, '')}/v1/chat/completions`;
  let currentMaxTokens = maxTokens;

  for (let attempt = 0; attempt < 2; attempt++) {
    const payload = {
      model: modelId,
      messages,
      temperature,
      top_p: 0.95,
      top_k: 64,
      presence_penalty: 0.0,
      repetition_penalty: 1.0,
      max_tokens: currentMaxTokens,
      ...(think
        ? { chat_template_kwargs: { enable_thinking: true } }
        : {
            reasoning_effort: 'off',
            chat_template_kwargs: { enable_thinking: false },
          }),
    };

    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`oMLX chat/completions failed (HTTP ${res.status}): ${errText.slice(0, 300)}`);
    }

    const data = await res.json();
    const choice = data?.choices?.[0];
    if (!choice) {
      throw new Error(`oMLX returned no choices: ${JSON.stringify(data).slice(0, 300)}`);
    }
    if (choice.finish_reason === 'length') {
      if (attempt === 0 && currentMaxTokens < 16384) {
        currentMaxTokens = Math.min(currentMaxTokens * 2, 16384);
        continue;
      }
      throw new Error(`oMLX response truncated (finish_reason=length) at max_tokens=${currentMaxTokens}`);
    }

    const reasoningText = choice.message?.reasoning_content ?? choice.message?.reasoning ?? '';
    return {
      rawContent: choice.message?.content ?? '',
      reasoningText,
      finishReason: choice.finish_reason,
    };
  }
}

export async function rewriteSection({
  baseUrl,
  modelId,
  title,
  excerpt,
  section,
  temperature = 1.0,
  maxTokens = 4096,
  think = false,
  fetchImpl = globalThis.fetch,
}) {
  const userPrompt = buildSectionUserPrompt({
    title,
    excerpt,
    sectionHeading: section.heading,
    sectionText: section.text,
  });

  const firstCall = await callOmlxChat({
    baseUrl,
    modelId,
    messages: [
      { role: 'system', content: STAGE1_SYSTEM_PROMPT },
      { role: 'user', content: userPrompt },
    ],
    temperature,
    maxTokens,
    think,
    fetchImpl,
  });

  const firstClean = sanitizeModelResponse(firstCall.rawContent, {
    originalSection: section.text,
    think,
    reasoningText: firstCall.reasoningText,
  });

  let parity = checkParity(section.text, firstClean.content, {
    schema: 'none',
    allowFrontmatterDiff: true,
    isSection: true,
  });

  if (parity.ok) {
    return {
      text: firstClean.content,
      parity,
      repaired: false,
      thinkingLeaked: firstClean.thinkingLeaked,
    };
  }

  // 1 automatic repair retry feeding exact parity errors back to Gemma 4
  const repairPrompt = buildRepairUserPrompt({
    originalSection: section.text,
    firstAttempt: firstClean.content,
    parityErrors: parity.errors,
  });

  const repairCall = await callOmlxChat({
    baseUrl,
    modelId,
    messages: [
      { role: 'system', content: STAGE1_SYSTEM_PROMPT },
      { role: 'user', content: repairPrompt },
    ],
    temperature,
    maxTokens,
    think,
    fetchImpl,
  });

  const repairClean = sanitizeModelResponse(repairCall.rawContent, {
    originalSection: section.text,
    think,
    reasoningText: repairCall.reasoningText,
  });

  parity = checkParity(section.text, repairClean.content, {
    schema: 'none',
    allowFrontmatterDiff: true,
    isSection: true,
  });

  return {
    text: repairClean.content,
    parity,
    repaired: true,
    thinkingLeaked: firstClean.thinkingLeaked || repairClean.thinkingLeaked,
  };
}

// ---------------------------------------------------------------------------
// Stage 3 Claude Code CLI runner (zero OAuth mutation)
// ---------------------------------------------------------------------------

export function defaultExecRunner(cmd, args, { input } = {}) {
  const res = spawnSync(cmd, args, {
    input,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    error: res.error,
  };
}

export function checkClaudeAuth(execRunner = defaultExecRunner) {
  const res = execRunner('claude', ['auth', 'status']);
  if (res.error) {
    return { loggedIn: false, reason: res.error.message };
  }
  const combined = `${res.stdout}\n${res.stderr}`.trim();
  try {
    const parsed = JSON.parse(res.stdout);
    if (typeof parsed.loggedIn === 'boolean') {
      return {
        loggedIn: parsed.loggedIn,
        reason: parsed.loggedIn ? 'ok' : combined || 'loggedIn: false',
      };
    }
  } catch {
    // Non-JSON status output fallback
  }
  if (res.status === 0 && !/loggedIn["']?\s*:\s*false/i.test(combined) && !/not logged in/i.test(combined)) {
    return { loggedIn: true, reason: 'ok' };
  }
  return { loggedIn: false, reason: combined || `exit ${res.status}` };
}

function shellQuote(arg) {
  if (/^[A-Za-z0-9_./:=+-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

// ---------------------------------------------------------------------------
// CLI options & orchestrator
// ---------------------------------------------------------------------------

export function defaultOutputPaths(inputPath, { inPlace = false, gemmaOut = null, out = null } = {}) {
  const dir = path.dirname(inputPath);
  const ext = path.extname(inputPath) || '.mdx';
  const stem = path.basename(inputPath, ext);
  return {
    gemmaOutPath: gemmaOut ?? path.join(dir, `${stem}.gemma4${ext}`),
    outPath: out ?? (inPlace ? inputPath : path.join(dir, `${stem}.opus56${ext}`)),
  };
}

export function parseArgs(argv) {
  const opts = {
    input: null,
    out: null,
    gemmaOut: null,
    inPlace: false,
    factSheet: null,
    model: null,
    url: DEFAULT_OMLX_URL,
    temperature: 1.0,
    maxTokens: 4096,
    think: false,
    skipOpus: false,
    opusOnly: false,
    allowParityFail: false,
    schema: 'article',
    help: false,
  };

  let i = 0;
  const requireValue = (flag) => {
    const val = argv[++i];
    if (val === undefined || val.startsWith('--')) {
      throw new Error(`${flag} requires a value`);
    }
    return val;
  };

  for (; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out') opts.out = requireValue('--out');
    else if (arg === '--gemma-out') opts.gemmaOut = requireValue('--gemma-out');
    else if (arg === '--in-place') opts.inPlace = true;
    else if (arg === '--fact-sheet') opts.factSheet = requireValue('--fact-sheet');
    else if (arg === '--model') opts.model = requireValue('--model');
    else if (arg === '--url') opts.url = requireValue('--url');
    else if (arg === '--temperature') {
      opts.temperature = Number(requireValue('--temperature'));
      if (!Number.isFinite(opts.temperature)) throw new Error('--temperature must be a number');
    } else if (arg === '--max-tokens') {
      opts.maxTokens = Number(requireValue('--max-tokens'));
      if (!Number.isInteger(opts.maxTokens) || opts.maxTokens <= 0) {
        throw new Error('--max-tokens must be a positive integer');
      }
    } else if (arg === '--think') opts.think = true;
    else if (arg === '--skip-opus') opts.skipOpus = true;
    else if (arg === '--opus-only') opts.opusOnly = true;
    else if (arg === '--allow-parity-fail') opts.allowParityFail = true;
    else if (arg === '--schema') opts.schema = requireValue('--schema');
    else if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg.startsWith('--')) throw new Error(`Unknown flag: ${arg}`);
    else if (!opts.input) opts.input = arg;
    else throw new Error(`Unexpected positional argument: ${arg}`);
  }

  return opts;
}

export async function run(argv = process.argv.slice(2), deps = {}) {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const execRunner = deps.execRunner ?? defaultExecRunner;
  const slopRunner = deps.slopRunner ?? runSlopTells;
  const logger = deps.logger ?? console;

  const opts = parseArgs(argv);
  if (opts.help || !opts.input) {
    const usage =
      'Usage: node scripts/prose-polish.mjs <input.mdx> [--out <final.mdx>] [--gemma-out <gemma.mdx>] [--in-place] [--fact-sheet <fact-sheet.md>] [--model <id>] [--url http://127.0.0.1:8000] [--temperature 1.0] [--max-tokens 4096] [--think] [--skip-opus] [--opus-only] [--allow-parity-fail] [--schema article|project|none]';
    if (opts.help) {
      logger.log(usage);
      return 0;
    }
    logger.error(usage);
    return 1;
  }

  const inputPath = opts.input;
  const { gemmaOutPath, outPath } = defaultOutputPaths(inputPath, {
    inPlace: opts.inPlace,
    gemmaOut: opts.gemmaOut,
    out: opts.out,
  });

  const originalText = await readFile(inputPath, 'utf8');
  const { frontmatter, header, sections } = splitMdxHeaderAndSections(originalText);

  let title = '';
  let excerpt = '';
  if (frontmatter) {
    try {
      const fmData = parseYamlSubset(frontmatter.yaml);
      title = typeof fmData.title === 'string' ? fmData.title : '';
      excerpt = typeof fmData.excerpt === 'string' ? fmData.excerpt : '';
    } catch {
      // Schema validator in checkParity reports malformed YAML
    }
  }

  let gemmaText;
  let stage1Results = [];

  if (opts.opusOnly) {
    if (!existsSync(gemmaOutPath)) {
      throw new Error(`--opus-only requires existing Gemma 4 output at ${gemmaOutPath}`);
    }
    gemmaText = await readFile(gemmaOutPath, 'utf8');
  } else {
    const modelId = await resolveModelId(opts.url, opts.model, fetchImpl);
    logger.log(`Stage 1: rewriting ${sections.length} section(s) with ${modelId} (think=${opts.think})`);

    const rewrittenParts = [];
    for (let i = 0; i < sections.length; i++) {
      const sec = sections[i];
      const res = await rewriteSection({
        baseUrl: opts.url,
        modelId,
        title,
        excerpt,
        section: sec,
        temperature: opts.temperature,
        maxTokens: opts.maxTokens,
        think: opts.think,
        fetchImpl,
      });
      stage1Results.push(res);
      rewrittenParts.push(res.text);
      if (res.thinkingLeaked) {
        logger.warn(`  ! Section ${i + 1} (${sec.heading ?? 'intro'}): stripped leaked thinking tokens`);
      }
      if (res.repaired) {
        logger.log(
          `  ~ Section ${i + 1} (${sec.heading ?? 'intro'}): repair retry ${res.parity.ok ? 'succeeded' : 'still has parity issues'}`,
        );
      }
    }

    const bodyJoined = rewrittenParts
      .map((s) => s.trim())
      .filter(Boolean)
      .join('\n\n');
    gemmaText = `${header}${bodyJoined}${bodyJoined ? '\n' : ''}`;
    await writeFile(gemmaOutPath, gemmaText, 'utf8');
    logger.log(`Stage 1 wrote: ${gemmaOutPath}`);
  }

  // Stage 2: Full-document parity + optional non-blocking slop_tells
  const stage2Parity = checkParity(originalText, gemmaText, { schema: opts.schema });
  const stage2Slop = slopRunner(inputPath, gemmaOutPath);

  if (!stage2Parity.ok) {
    logger.error(`Stage 2 parity FAIL (${stage2Parity.errors.length} error(s)) on ${gemmaOutPath}:`);
    for (const err of stage2Parity.errors) {
      logger.error(`  FAIL [${err.check}] ${err.message}`);
    }
    if (!opts.allowParityFail) {
      return 1;
    }
  } else {
    logger.log(`Stage 2 parity PASS: ${gemmaOutPath}`);
  }

  if (opts.skipOpus) {
    return 0;
  }

  // Stage 3: Claude Opus 5.6 confirmation gate
  const auth = checkClaudeAuth(execRunner);
  if (!auth.loggedIn) {
    const cmdParts = [
      'node',
      'scripts/prose-polish.mjs',
      shellQuote(inputPath),
      '--gemma-out',
      shellQuote(gemmaOutPath),
      '--out',
      shellQuote(outPath),
    ];
    if (opts.factSheet) {
      cmdParts.push('--fact-sheet', shellQuote(opts.factSheet));
    }
    if (opts.schema !== 'article') {
      cmdParts.push('--schema', shellQuote(opts.schema));
    }
    if (opts.allowParityFail) {
      cmdParts.push('--allow-parity-fail');
    }
    cmdParts.push('--opus-only');

    logger.error(`Stage 3 skipped: Claude Code CLI is not logged in (${auth.reason}).`);
    logger.error(`Run \`claude auth login\` manually, then run:\n  ${cmdParts.join(' ')}`);
    return 2;
  }

  const factSheetText = opts.factSheet ? await readFile(opts.factSheet, 'utf8') : null;
  const opusPrompt = buildOpusAuditPrompt({
    originalText,
    gemmaText,
    parityReport: stage2Parity,
    slopTelemetry: stage2Slop,
    factSheetText,
  });

  const opusRes = execRunner(
    'claude',
    ['-p', '--model', OPUS_MODEL, '--tools', '', '--no-session-persistence', '--setting-sources', ''],
    { input: opusPrompt },
  );

  if (opusRes.error || opusRes.status !== 0) {
    const auditPath = `${outPath}.audit.txt`;
    await writeFile(
      auditPath,
      `Opus invocation failed (status=${opusRes.status}): ${opusRes.error?.message ?? ''}\n\nSTDOUT:\n${opusRes.stdout}\n\nSTDERR:\n${opusRes.stderr}\n`,
      'utf8',
    );
    logger.error(`Stage 3 Opus invocation failed; audit saved to ${auditPath}`);
    return 1;
  }

  const parsed = parseOpusResponse(opusRes.stdout);
  if (!parsed.verdict || parsed.verdict === 'FAIL' || !parsed.finalMdx) {
    const auditPath = `${outPath}.audit.txt`;
    await writeFile(auditPath, parsed.raw, 'utf8');
    logger.error(
      `Stage 3 Verdict: ${parsed.verdict ?? 'MISSING/INVALID'} (sentinels ${parsed.finalMdx ? 'present' : 'missing/empty'}). Did not touch ${outPath}. Audit saved to ${auditPath}`,
    );
    return 1;
  }

  const finalCandidate = `${parsed.finalMdx.trimEnd()}\n`;
  const stage3Parity = checkParity(originalText, finalCandidate, { schema: opts.schema });
  if (!stage3Parity.ok && !opts.allowParityFail) {
    const auditPath = `${outPath}.audit.txt`;
    const errLines = stage3Parity.errors.map((e) => `  FAIL [${e.check}] ${e.message}`).join('\n');
    await writeFile(auditPath, `${parsed.raw}\n\n--- STAGE 3 PARITY ERRORS ---\n${errLines}\n`, 'utf8');
    logger.error(
      `Stage 3 parity FAIL (${stage3Parity.errors.length} error(s)). Did not touch ${outPath}. Audit saved to ${auditPath}`,
    );
    return 1;
  }

  await writeFile(outPath, finalCandidate, 'utf8');
  await rm(`${outPath}.audit.txt`, { force: true });
  const finalSlop = slopRunner(inputPath, outPath);
  logger.log(`Stage 3 Verdict: ${parsed.verdict} — wrote ${outPath}`);
  if (parsed.audit) {
    logger.log(`Audit:\n${parsed.audit}`);
  }
  if (finalSlop && !finalSlop.error && finalSlop.original?.features && finalSlop.candidate?.features) {
    const a = finalSlop.original.features;
    const b = finalSlop.candidate.features;
    logger.log(
      `slop_tells (non-blocking): words ${a.words}->${b.words}, sent_len_cv ${a.sent_len_cv}->${b.sent_len_cv}, short_sent_share ${a.short_sent_share}->${b.short_sent_share}, ai_vocab_per1k ${a.ai_vocab_per1k}->${b.ai_vocab_per1k}, numbers_per1k ${a.numbers_per1k}->${b.numbers_per1k}`,
    );
  }

  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const code = await run();
    process.exit(code);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
