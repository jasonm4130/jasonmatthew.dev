import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultOutputPaths, parseOpusResponse, resolveModelId, run, sanitizeModelResponse } from './prose-polish.mjs';

let dir;
const silentLogger = { log: () => {}, warn: () => {}, error: () => {} };

const SAMPLE_DOC = `---
title: 'Weight-Only Int8 Test'
excerpt: 'Kept drift at 1.04e-5 across 2,000 CI texts.'
publishDate: 2027-01-01
tags:
  - rust
  - onnx
draft: true
kind: buildlog
threads:
  - applied-ai
---

import {
  ParityChart,
  HelperNote,
} from './charts.astro';

Across 2,000 CI texts, \`Ettin-32M\` kept drift at **1.04e-5** with zero mask flips.

## Why weight-only int8 works

Full \`int8\` matmuls flipped 1,894 tokens at 0.05.

\`\`\`rust title="model.rs" {2-4}
## this comment is inside a fence
fn ok() -> f32 { 1.04e-5 }
\`\`\`
`;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'prose-polish-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test('defaultOutputPaths uses non-destructive sibling defaults unless --in-place', () => {
  const input = '/tmp/work/post.mdx';
  assert.deepEqual(defaultOutputPaths(input), {
    gemmaOutPath: '/tmp/work/post.gemma4.mdx',
    outPath: '/tmp/work/post.opus56.mdx',
  });
  assert.deepEqual(defaultOutputPaths(input, { inPlace: true }), {
    gemmaOutPath: '/tmp/work/post.gemma4.mdx',
    outPath: '/tmp/work/post.mdx',
  });
});

test('resolveModelId matches oMLX -- and / Gemma 4 26B-A4B 8-bit IDs', async () => {
  const mockFetch = async () =>
    Response.json({
      data: [{ id: 'mlx-community--Qwen3.8-27B-4bit' }, { id: 'mlx-community--gemma-4-26b-a4b-it-8bit' }],
    });
  assert.equal(
    await resolveModelId('http://127.0.0.1:8000', null, mockFetch),
    'mlx-community--gemma-4-26b-a4b-it-8bit',
  );

  const slashFetch = async () =>
    Response.json({
      data: [{ id: 'mlx-community/gemma-4-26b-a4b-it-8bit' }],
    });
  assert.equal(
    await resolveModelId('http://127.0.0.1:8000', null, slashFetch),
    'mlx-community/gemma-4-26b-a4b-it-8bit',
  );
});

test('sanitizeModelResponse strips closed thought blocks, unwraps outer fence, and rejects unclosed leakage', () => {
  const leaked = sanitizeModelResponse(
    '<|channel>thought\nlet me think...\n<channel|>\n```mdx\nClean prose 1.04e-5.\n```',
    { originalSection: 'Original prose 1.04e-5.' },
  );
  assert.equal(leaked.thinkingLeaked, true);
  assert.equal(leaked.content, 'Clean prose 1.04e-5.');

  assert.throws(
    () => sanitizeModelResponse('<|channel>thought\nunclosed reasoning', { originalSection: 'Orig' }),
    /Unclosed thinking block/,
  );

  assert.throws(
    () => sanitizeModelResponse('', { originalSection: 'Orig', reasoningText: 'secret thoughts' }),
    /only thinking\/reasoning tokens/,
  );
});

test('full offline Stage 1 + 2 + 3 flow verifies oMLX payload, preserves header, retries parity, and writes final MDX', async () => {
  const inputPath = join(dir, 'sample.mdx');
  const factSheetPath = join(dir, 'fact-sheet.md');
  writeFileSync(inputPath, SAMPLE_DOC, 'utf8');
  writeFileSync(factSheetPath, '- Ettin-32M max diff: 1.04e-5\n- Full int8 flips: 1,894 at 0.05\n', 'utf8');

  const chatRequests = [];
  let sectionCallCount = 0;

  const fetchImpl = async (url, init = {}) => {
    if (url.endsWith('/v1/models')) {
      return Response.json({ data: [{ id: 'mlx-community--gemma-4-26b-a4b-it-8bit' }] });
    }
    const payload = JSON.parse(init.body);
    chatRequests.push(payload);
    sectionCallCount++;

    // Section 1 (intro): return valid tightened prose
    if (sectionCallCount === 1) {
      return Response.json({
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: 'Across 2,000 CI texts, `Ettin-32M` held drift to **1.04e-5**. Zero masks flipped.',
            },
          },
        ],
      });
    }
    // Section 2 first attempt: drop 1,894 to trigger 1-shot parity repair retry
    if (sectionCallCount === 2) {
      return Response.json({
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content:
                '## Why weight-only int8 works\n\nFull `int8` matmuls flipped many tokens at 0.05.\n\n```rust title="model.rs" {2-4}\n## this comment is inside a fence\nfn ok() -> f32 { 1.04e-5 }\n```',
            },
          },
        ],
      });
    }
    // Section 2 repair retry: restore 1,894
    return Response.json({
      choices: [
        {
          finish_reason: 'stop',
          message: {
            content:
              '## Why weight-only int8 works\n\nFull `int8` matmuls flipped 1,894 tokens at 0.05.\n\n```rust title="model.rs" {2-4}\n## this comment is inside a fence\nfn ok() -> f32 { 1.04e-5 }\n```',
          },
        },
      ],
    });
  };

  const claudeCalls = [];
  const execRunner = (cmd, args, opts = {}) => {
    claudeCalls.push({ cmd, args, input: opts.input });
    if (cmd === 'claude' && args[0] === 'auth') {
      return { status: 0, stdout: JSON.stringify({ loggedIn: true }), stderr: '' };
    }
    if (cmd === 'claude' && args[0] === '-p') {
      // Simulate Opus returning confirmed final MDX with preserved header
      const gemmaOut = readFileSync(join(dir, 'sample.gemma4.mdx'), 'utf8');
      return {
        status: 0,
        stdout: [
          '## Verdict',
          'PASS WITH FIXES',
          '',
          '## Technical & Voice Audit',
          '- Verified 2,000 CI texts, 1.04e-5, 1,894 flips at 0.05, and Rust fence.',
          '',
          '<<<FINAL_MDX>>>',
          gemmaOut.trimEnd(),
          '<<<END_FINAL_MDX>>>',
        ].join('\n'),
        stderr: '',
      };
    }
    throw new Error(`Unexpected command: ${cmd} ${args.join(' ')}`);
  };

  const code = await run([inputPath, '--fact-sheet', factSheetPath], {
    fetchImpl,
    execRunner,
    slopRunner: () => null,
    logger: silentLogger,
  });

  assert.equal(code, 0);
  // 1st section + 2nd section initial + 2nd section repair = 3 chat completions
  assert.equal(chatRequests.length, 3);
  for (const req of chatRequests) {
    assert.equal(req.model, 'mlx-community--gemma-4-26b-a4b-it-8bit');
    assert.equal(req.temperature, 1.0);
    assert.equal(req.top_p, 0.95);
    assert.equal(req.top_k, 64);
    assert.equal(req.presence_penalty, 0.0);
    assert.equal(req.repetition_penalty, 1.0);
    assert.equal(req.reasoning_effort, 'off');
    assert.deepEqual(req.chat_template_kwargs, { enable_thinking: false });
  }
  // Repair prompt includes the parity violation
  assert.match(chatRequests[2].messages[1].content, /1894/);

  // Verify Claude CLI args (no --bare, uses claude-opus-5-6)
  const opusCall = claudeCalls.find((c) => c.args[0] === '-p');
  assert.ok(opusCall);
  assert.ok(opusCall.args.includes('claude-opus-5-6'));
  assert.ok(!opusCall.args.includes('--bare'));
  assert.match(opusCall.input, /Verified Fact Sheet/);
  assert.match(opusCall.input, /Ettin-32M max diff: 1\.04e-5/);

  // Multi-line import header preserved verbatim in both outputs
  const gemmaText = readFileSync(join(dir, 'sample.gemma4.mdx'), 'utf8');
  const opusText = readFileSync(join(dir, 'sample.opus56.mdx'), 'utf8');
  assert.ok(gemmaText.includes("import {\n  ParityChart,\n  HelperNote,\n} from './charts.astro';"));
  assert.ok(opusText.includes("import {\n  ParityChart,\n  HelperNote,\n} from './charts.astro';"));
});

test('finish_reason=length retries once with doubled max_tokens and fails if still truncated', async () => {
  const inputPath = join(dir, 'short.mdx');
  writeFileSync(
    inputPath,
    `---\ntitle: T\nexcerpt: E\npublishDate: 2027-01-01\n---\n\nSingle sentence with 42 items.\n`,
    'utf8',
  );

  const seenMaxTokens = [];
  const fetchImpl = async (url, init = {}) => {
    if (url.endsWith('/v1/models')) {
      return Response.json({ data: [{ id: 'mlx-community--gemma-4-26b-a4b-it-8bit' }] });
    }
    const payload = JSON.parse(init.body);
    seenMaxTokens.push(payload.max_tokens);
    if (seenMaxTokens.length === 1) {
      return Response.json({ choices: [{ finish_reason: 'length', message: { content: 'Truncated' } }] });
    }
    return Response.json({
      choices: [{ finish_reason: 'stop', message: { content: 'Single sentence holding 42 items.' } }],
    });
  };

  const code = await run([inputPath, '--max-tokens', '1024', '--skip-opus'], {
    fetchImpl,
    slopRunner: () => null,
    logger: silentLogger,
  });
  assert.equal(code, 0);
  assert.deepEqual(seenMaxTokens, [1024, 2048]);

  const alwaysLengthFetch = async (url) => {
    if (url.endsWith('/v1/models')) {
      return Response.json({ data: [{ id: 'mlx-community--gemma-4-26b-a4b-it-8bit' }] });
    }
    return Response.json({ choices: [{ finish_reason: 'length', message: { content: 'Truncated' } }] });
  };
  await assert.rejects(
    run([inputPath, '--skip-opus'], { fetchImpl: alwaysLengthFetch, slopRunner: () => null, logger: silentLogger }),
    /truncated \(finish_reason=length\)/,
  );
});

test('expired Claude auth returns exit 2 without touching <out> and prints --opus-only rerun command', async () => {
  const inputPath = join(dir, 'auth.mdx');
  const gemmaPath = join(dir, 'auth.gemma4.mdx');
  const outPath = join(dir, 'auth.opus56.mdx');
  const doc = `---\ntitle: T\nexcerpt: E\npublishDate: 2027-01-01\n---\n\nText with 10 items.\n`;
  writeFileSync(inputPath, doc, 'utf8');
  writeFileSync(gemmaPath, doc, 'utf8');

  const messages = [];
  const captureLogger = {
    log: (m) => messages.push(m),
    warn: (m) => messages.push(m),
    error: (m) => messages.push(m),
  };

  const execRunner = (cmd, args) => {
    if (cmd === 'claude' && args[0] === 'auth') {
      return { status: 1, stdout: JSON.stringify({ loggedIn: false }), stderr: '' };
    }
    throw new Error(`Should never invoke ${cmd} ${args.join(' ')} when loggedIn=false`);
  };

  const code = await run([inputPath, '--opus-only'], {
    execRunner,
    slopRunner: () => null,
    logger: captureLogger,
  });

  assert.equal(code, 2);
  assert.equal(existsSync(outPath), false);
  assert.ok(messages.some((m) => m.includes('--opus-only')));
});

test('Stage 3 FAIL verdict or missing sentinels leaves existing <out> untouched and saves .audit.txt', async () => {
  const inputPath = join(dir, 'failgate.mdx');
  const gemmaPath = join(dir, 'failgate.gemma4.mdx');
  const outPath = join(dir, 'failgate.opus56.mdx');
  const doc = `---\ntitle: T\nexcerpt: E\npublishDate: 2027-01-01\n---\n\nMeasured 10 items.\n`;
  writeFileSync(inputPath, doc, 'utf8');
  writeFileSync(gemmaPath, doc, 'utf8');
  writeFileSync(outPath, 'SENTINEL_EXISTING_CONTENT', 'utf8');

  const execFail = (cmd, args) => {
    if (args[0] === 'auth') return { status: 0, stdout: '{"loggedIn":true}', stderr: '' };
    return {
      status: 0,
      stdout: '## Verdict\nFAIL\n\n## Technical & Voice Audit\n- Caveat softened.\n',
      stderr: '',
    };
  };

  const codeFail = await run([inputPath, '--opus-only'], {
    execRunner: execFail,
    slopRunner: () => null,
    logger: silentLogger,
  });
  assert.equal(codeFail, 1);
  assert.equal(readFileSync(outPath, 'utf8'), 'SENTINEL_EXISTING_CONTENT');
  assert.equal(existsSync(`${outPath}.audit.txt`), true);

  // Missing sentinels on PASS also refuses to overwrite <out>
  const execMissingSentinels = (cmd, args) => {
    if (args[0] === 'auth') return { status: 0, stdout: '{"loggedIn":true}', stderr: '' };
    return {
      status: 0,
      stdout: '## Verdict\nPASS\n\n## Technical & Voice Audit\n- Looks fine.\n',
      stderr: '',
    };
  };
  const codeMissing = await run([inputPath, '--opus-only'], {
    execRunner: execMissingSentinels,
    slopRunner: () => null,
    logger: silentLogger,
  });
  assert.equal(codeMissing, 1);
  assert.equal(readFileSync(outPath, 'utf8'), 'SENTINEL_EXISTING_CONTENT');

  const parsed = parseOpusResponse(
    '## Verdict\nPASS\n## Technical & Voice Audit\n- ok\n<<<FINAL_MDX>>>\nhi\n<<<END_FINAL_MDX>>>',
  );
  assert.equal(parsed.verdict, 'PASS');
  assert.equal(parsed.finalMdx, 'hi');
});

test('--think enables thinking and Stage 3 parity fail leaves <out> untouched', async () => {
  const inputPath = join(dir, 'think.mdx');
  const outPath = join(dir, 'think.opus56.mdx');
  const doc = `---\ntitle: T\nexcerpt: E\npublishDate: 2027-01-01\n---\n\nMeasured 10 items.\n`;
  writeFileSync(inputPath, doc, 'utf8');
  writeFileSync(outPath, 'KEEP_EXISTING', 'utf8');

  let seenPayload = null;
  const fetchImpl = async (url, init = {}) => {
    if (url.endsWith('/v1/models')) {
      return Response.json({ data: [{ id: 'mlx-community--gemma-4-26b-a4b-it-8bit' }] });
    }
    seenPayload = JSON.parse(init.body);
    return Response.json({
      choices: [{ finish_reason: 'stop', message: { content: 'Measured 10 items clearly.' } }],
    });
  };

  const execBadParity = (_cmd, args) => {
    if (args[0] === 'auth') return { status: 0, stdout: '{"loggedIn":true}', stderr: '' };
    return {
      status: 0,
      stdout: [
        '## Verdict',
        'PASS',
        '',
        '## Technical & Voice Audit',
        '- Minor tweak.',
        '',
        '<<<FINAL_MDX>>>',
        doc.replace('10 items', 'several items'),
        '<<<END_FINAL_MDX>>>',
      ].join('\n'),
      stderr: '',
    };
  };

  const code = await run([inputPath, '--think'], {
    fetchImpl,
    execRunner: execBadParity,
    slopRunner: () => null,
    logger: silentLogger,
  });

  assert.equal(code, 1);
  assert.deepEqual(seenPayload.chat_template_kwargs, { enable_thinking: true });
  assert.equal(seenPayload.reasoning_effort, undefined);
  assert.equal(readFileSync(outPath, 'utf8'), 'KEEP_EXISTING');
  assert.match(readFileSync(`${outPath}.audit.txt`, 'utf8'), /STAGE 3 PARITY ERRORS/);
});

test('regression: passing Stage 3 removes stale .audit.txt and parseArgs rejects missing flag values', async () => {
  const { parseArgs } = await import('./prose-polish.mjs');
  assert.throws(() => parseArgs(['post.mdx', '--out']), /--out/);
  assert.throws(() => parseArgs(['post.mdx', '--out', '--skip-opus']), /--out/);

  const inputPath = join(dir, 'stale.mdx');
  const gemmaPath = join(dir, 'stale.gemma4.mdx');
  const outPath = join(dir, 'stale.opus56.mdx');
  const auditPath = `${outPath}.audit.txt`;
  const doc = `---\ntitle: T\nexcerpt: E\npublishDate: 2027-01-01\n---\n\nMeasured 10 items.\n`;
  writeFileSync(inputPath, doc, 'utf8');
  writeFileSync(gemmaPath, doc, 'utf8');
  writeFileSync(auditPath, 'STALE AUDIT FROM PRIOR FAIL\n', 'utf8');

  const code = await run([inputPath, '--opus-only'], {
    execRunner: (_cmd, args) => {
      if (args[0] === 'auth') return { status: 0, stdout: '{"loggedIn":true}', stderr: '' };
      return {
        status: 0,
        stdout: [
          '## Verdict',
          'PASS',
          '',
          '## Technical & Voice Audit',
          '- Verified.',
          '',
          '<<<FINAL_MDX>>>',
          doc.trimEnd(),
          '<<<END_FINAL_MDX>>>',
        ].join('\n'),
        stderr: '',
      };
    },
    slopRunner: () => null,
    logger: silentLogger,
  });

  assert.equal(code, 0);
  assert.equal(existsSync(outPath), true);
  assert.equal(existsSync(auditPath), false, 'Expected stale .audit.txt to be removed after passing Stage 3');
});
