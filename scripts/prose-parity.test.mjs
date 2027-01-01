import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkParity, parseYamlSubset, splitMdxHeaderAndSections, validateFrontmatterSchema } from './prose-parity.mjs';

const REAL_STAGED_DRAFT =
  '/Users/jasonmatthew/.local/state/agent-reports/2027-01-01-ships-log-redaction-staging/blog-draft/context-redaction-on-cpu.mdx';

const SAMPLE_MDX = `---
title: 'Context-Only Secret Redaction on CPU: Sample'
excerpt: 'Distilled 32M encoder caught 826 of 829 secrets at 2.04% false positives.'
publishDate: 2027-01-01
tags:
  - redaction
  - rust
draft: true
kind: buildlog
threads:
  - applied-ai
related:
  - label: "The Goblin's Game Parlour"
    href: /projects/goblins-game-parlour
---

import SmallModelGeneralizationChart from './SmallModelGeneralizationChart.astro';
import {
  ArmX86ParityChart,
  HelperWidget,
} from './ArmX86ParityChart.astro';

Across 15,812 passages (\`829\` spans) in \`build-4\`, exact-format rules caught **175 of 829** (\`21.11%\`).
We keep \`Ettin-32M\` (\`redaction-model-28\`) and \`Ettin-17M-span\` separate across \`gold-v1\`, \`gen4_v3\`, and \`bge-m3\`.
On x86 \`i5-11500T\` with AVX-512, weight-only \`int8\` + \`fp32\` compute kept max diff at 1.04e-5 and p99.9 diff at 4.1e-6.[^1]

{/* internal reviewer note */}
[QUESTION FOR JASON: confirm build-4 snapshot date]

:::note[Three separate tracks]
Track A and Track B stay separate. See [the reranker post](/writing/decision-model-rerankers).
:::

## Deleting name-guessing and entropy rules

In \`REDACTION_VERSION = 28\`, we dropped heuristics and evaluated \`826 / 829\` spans across 140–200 token windows.

<SmallModelGeneralizationChart>
  Track B short-secret span recall (&lt;32-char secrets) on M5 Max.
</SmallModelGeneralizationChart>

| Model | Kind | Finding | Score |
| --- | --- | --- | ---: |
| \`Ettin-32M\` | Order-invariant | CANDIDATE, NOT FROZEN | 99.64% |
| \`Char-CNN\` | — | Baseline | 0.7555 |

![Architecture diagram](/images/blog/redaction.png)

## Making tract-onnx faster

\`\`\`rust title="crates/redact-model/src/model.rs" {4-10,20-29}
## comment inside code fence is not an h2 heading
fn score() -> f32 { 1.04e-5 }
\`\`\`

~~~~md
~~~
nested tilde block
~~~
~~~~

[^1]: Tested on i5-11500T and M5 Max.
`;

test('splitMdxHeaderAndSections locks frontmatter and multi-line imports and ignores ## inside fences', () => {
  const split = splitMdxHeaderAndSections(SAMPLE_MDX);
  assert.ok(split.frontmatter);
  assert.equal(split.imports.length, 2);
  assert.match(split.imports[1], /HelperWidget/);
  assert.ok(
    split.header.includes("import {\n  ArmX86ParityChart,\n  HelperWidget,\n} from './ArmX86ParityChart.astro';"),
  );
  assert.equal(split.sections.length, 3);
  assert.equal(split.sections[0].heading, null);
  assert.equal(split.sections[1].heading, 'Deleting name-guessing and entropy rules');
  assert.equal(split.sections[2].heading, 'Making tract-onnx faster');
  // ## inside rust code fence did not split section 2
  assert.match(split.sections[2].text, /## comment inside code fence/);
});

test('identical MDX passes parity with zero errors', () => {
  const res = checkParity(SAMPLE_MDX, SAMPLE_MDX);
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(res.stats.origH2Count, 2);
  assert.equal(res.stats.origFenceCount, 2);
  assert.equal(res.stats.origTableCount, 1);
});

test('valid prose tightening, Prettier table padding, and numeric format normalisation pass parity', () => {
  const polished = SAMPLE_MDX.replace(
    'Across 15,812 passages (`829` spans) in `build-4`, exact-format rules caught **175 of 829** (`21.11%`).',
    'Across 15812 passages (`829` spans) in `build-4`, exact-format rules alone caught **175 of 829** (`21.11%`).',
  )
    .replace('`826 / 829` spans across 140–200 token windows.', '`826 / 829` spans across 140-200 token windows.')
    .replace(
      '| `Ettin-32M` | Order-invariant | CANDIDATE, NOT FROZEN | 99.64% |',
      '|  `Ettin-32M`  |   Order-invariant  |  CANDIDATE, NOT FROZEN  |   99.64%  |',
    );

  const res = checkParity(SAMPLE_MDX, polished);
  assert.equal(res.ok, true, JSON.stringify(res.errors));
});

test('ratio spacing normalisation (826 / 829 vs 826/829) passes in prose', () => {
  const orig = `---\ntitle: T\nexcerpt: E\npublishDate: 2027-01-01\n---\n\nWe caught 826 / 829 secrets.\n`;
  const cand = `---\ntitle: T\nexcerpt: E\npublishDate: 2027-01-01\n---\n\nWe caught 826/829 secrets.\n`;
  const res = checkParity(orig, cand);
  assert.equal(res.ok, true, JSON.stringify(res.errors));
});

test('sentence-start capitalisation of hyphenated IDs and repeating existing named inline code pass, while new/numeric extras fail', () => {
  const orig = `---\ntitle: T\nexcerpt: E\npublishDate: 2027-01-01\n---\n\nUsing \`Ettin-32M\` on \`829\` items kept batch-1 fast.\n`;
  const okRepeatAndCap = `---\ntitle: T\nexcerpt: E\npublishDate: 2027-01-01\n---\n\nUsing \`Ettin-32M\` on \`829\` items worked. \`Ettin-32M\` stayed fast. Batch-1 stayed fast.\n`;
  assert.equal(checkParity(orig, okRepeatAndCap).ok, true);

  const badNewCode = `---\ntitle: T\nexcerpt: E\npublishDate: 2027-01-01\n---\n\nUsing \`Ettin-32M\` and \`Ettin-99M\` on \`829\` items kept batch-1 fast.\n`;
  assert.equal(checkParity(orig, badNewCode).ok, false);

  const badDupNumeric = `---\ntitle: T\nexcerpt: E\npublishDate: 2027-01-01\n---\n\nUsing \`Ettin-32M\` on \`829\` and \`829\` items kept batch-1 fast.\n`;
  assert.equal(checkParity(orig, badDupNumeric).ok, false);
});

test('frontmatter edits fail by default and schema validation catches bad fields', () => {
  const mutatedFm = SAMPLE_MDX.replace('draft: true', 'draft: false');
  const failDefault = checkParity(SAMPLE_MDX, mutatedFm);
  assert.equal(failDefault.ok, false);
  assert.ok(failDefault.errors.some((e) => e.check === 'frontmatter'));

  const allowDiffValid = checkParity(SAMPLE_MDX, mutatedFm, { allowFrontmatterDiff: true });
  assert.equal(allowDiffValid.ok, true, JSON.stringify(allowDiffValid.errors));

  const badKind = SAMPLE_MDX.replace('kind: buildlog', 'kind: rant');
  const failSchema = checkParity(SAMPLE_MDX, badKind, { allowFrontmatterDiff: true, schema: 'article' });
  assert.equal(failSchema.ok, false);
  assert.ok(failSchema.errors.some((e) => e.check === 'frontmatter-schema' && /kind/.test(e.message)));

  const projSchema = validateFrontmatterSchema(
    'title: P\ndescription: D\npublishDate: 2027-01-01\nliveUrl: not-a-url\n',
    'project',
  );
  assert.equal(projSchema.ok, false);
  assert.ok(projSchema.errors.some((e) => /liveUrl/.test(e)));

  const parsed = parseYamlSubset('title: "A: B"\ntags: [a, b]\nseriesOrder: 2\n');
  assert.equal(parsed.title, 'A: B');
  assert.deepEqual(parsed.tags, ['a', 'b']);
  assert.equal(parsed.seriesOrder, 2);
});

test('catches dropped/altered multi-line import, JSX component, and MDX validity errors', () => {
  const droppedImport = SAMPLE_MDX.replace('  HelperWidget,\n', '');
  assert.equal(checkParity(SAMPLE_MDX, droppedImport).ok, false);

  const missingJsx = SAMPLE_MDX.replace(
    '<SmallModelGeneralizationChart>\n  Track B short-secret span recall (&lt;32-char secrets) on M5 Max.\n</SmallModelGeneralizationChart>',
    'Track B short-secret span recall (&lt;32-char secrets) on M5 Max.',
  );
  const jsxRes = checkParity(SAMPLE_MDX, missingJsx);
  assert.equal(jsxRes.ok, false);
  assert.ok(jsxRes.errors.some((e) => e.check === 'jsx-tags'));

  const unescapedLt = SAMPLE_MDX.replace('&lt;32-char', '<32-char');
  const ltRes = checkParity(SAMPLE_MDX, unescapedLt);
  assert.equal(ltRes.ok, false);
  assert.ok(ltRes.errors.some((e) => e.check === 'mdx-validity'));

  const unbalancedBrace = SAMPLE_MDX.replace(
    'Track A and Track B stay separate.',
    'Track A {broken and Track B stay separate.',
  );
  const braceRes = checkParity(SAMPLE_MDX, unbalancedBrace);
  assert.equal(braceRes.ok, false);
  assert.ok(braceRes.errors.some((e) => e.check === 'mdx-validity'));
});

test('catches dropped h2, altered links/images, directives, sidenotes, comments, and [QUESTION FOR JASON]', () => {
  const demotedH2 = SAMPLE_MDX.replace(
    '## Deleting name-guessing and entropy rules',
    '### Deleting name-guessing and entropy rules',
  );
  assert.ok(checkParity(SAMPLE_MDX, demotedH2).errors.some((e) => e.check === 'headings'));

  const badLink = SAMPLE_MDX.replace('/writing/decision-model-rerankers', '/writing/wrong');
  assert.ok(checkParity(SAMPLE_MDX, badLink).errors.some((e) => e.check === 'links'));

  const badImg = SAMPLE_MDX.replace('/images/blog/redaction.png', '/images/blog/other.png');
  assert.ok(checkParity(SAMPLE_MDX, badImg).errors.some((e) => e.check === 'images'));

  const unclosedNote = SAMPLE_MDX.replace(':::\n\n## Deleting', '\n## Deleting');
  assert.ok(checkParity(SAMPLE_MDX, unclosedNote).errors.some((e) => e.check === 'directives'));

  const missingFootnoteDef = SAMPLE_MDX.replace('[^1]: Tested on i5-11500T and M5 Max.\n', '');
  assert.ok(checkParity(SAMPLE_MDX, missingFootnoteDef).errors.some((e) => e.check === 'sidenotes'));

  const droppedComment = SAMPLE_MDX.replace('{/* internal reviewer note */}\n', '');
  assert.ok(checkParity(SAMPLE_MDX, droppedComment).errors.some((e) => e.check === 'comments'));

  const droppedQuestion = SAMPLE_MDX.replace('[QUESTION FOR JASON: confirm build-4 snapshot date]\n', '');
  assert.ok(checkParity(SAMPLE_MDX, droppedQuestion).errors.some((e) => e.check === 'draft-questions'));
});

test('catches fenced code meta/body mutations and cell-by-cell table mutations', () => {
  const mutatedFenceMeta = SAMPLE_MDX.replace('{4-10,20-29}', '{4-10}');
  assert.ok(checkParity(SAMPLE_MDX, mutatedFenceMeta).errors.some((e) => e.check === 'code-fences'));

  const mutatedFenceBody = SAMPLE_MDX.replace('fn score() -> f32 { 1.04e-5 }', 'fn score() -> f32 { 0.0 }');
  assert.ok(checkParity(SAMPLE_MDX, mutatedFenceBody).errors.some((e) => e.check === 'code-fences'));

  const mutatedQualCell = SAMPLE_MDX.replace('Order-invariant', 'Deterministic');
  assert.ok(checkParity(SAMPLE_MDX, mutatedQualCell).errors.some((e) => e.check === 'tables'));

  const mutatedDashCell = SAMPLE_MDX.replace('| `Char-CNN` | — |', '| `Char-CNN` | - |');
  assert.ok(checkParity(SAMPLE_MDX, mutatedDashCell).errors.some((e) => e.check === 'tables'));

  const mutatedCaveatCell = SAMPLE_MDX.replace('CANDIDATE, NOT FROZEN', 'FROZEN');
  assert.ok(checkParity(SAMPLE_MDX, mutatedCaveatCell).errors.some((e) => e.check === 'tables'));
});

test('catches dropped technical IDs, dropped numbers, and hallucinated numbers', () => {
  const droppedTechId = SAMPLE_MDX.replace('AVX-512', 'SIMD');
  const techRes = checkParity(SAMPLE_MDX, droppedTechId);
  assert.equal(techRes.ok, false);
  assert.ok(techRes.errors.some((e) => e.check === 'technical-ids'));

  const droppedNum = SAMPLE_MDX.replace('1.04e-5', 'tiny drift');
  const numRes = checkParity(SAMPLE_MDX, droppedNum);
  assert.equal(numRes.ok, false);
  assert.ok(numRes.errors.some((e) => e.check === 'numbers'));

  const hallucinatedNum = SAMPLE_MDX.replace(
    'Track A and Track B stay separate.',
    'Track A and Track B stay 42% separate.',
  );
  const halRes = checkParity(SAMPLE_MDX, hallucinatedNum);
  assert.equal(halRes.ok, false);
  assert.ok(halRes.errors.some((e) => e.check === 'numbers' && /42%/.test(e.message)));
});

test('CLI exits 0 on parity pass and 1 on parity fail with --json output', () => {
  const dir = mkdtempSync(join(tmpdir(), 'parity-cli-'));
  try {
    const orig = join(dir, 'orig.mdx');
    const good = join(dir, 'good.mdx');
    const bad = join(dir, 'bad.mdx');
    writeFileSync(orig, SAMPLE_MDX);
    writeFileSync(good, SAMPLE_MDX);
    writeFileSync(bad, SAMPLE_MDX.replace('1.04e-5', '2.04e-5'));

    const script = fileURLToPath(new URL('./prose-parity.mjs', import.meta.url));
    const okRun = spawnSync(process.execPath, [script, orig, good, '--json'], { encoding: 'utf8' });
    assert.equal(okRun.status, 0);
    assert.equal(JSON.parse(okRun.stdout).ok, true);

    const failRun = spawnSync(process.execPath, [script, orig, bad, '--json'], { encoding: 'utf8' });
    assert.equal(failRun.status, 1);
    const parsedFail = JSON.parse(failRun.stdout);
    assert.equal(parsedFail.ok, false);
    assert.ok(parsedFail.errors.some((e) => e.check === 'numbers'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  'real staged draft context-redaction-on-cpu.mdx passes self-parity and catches mutations when present',
  { skip: !existsSync(REAL_STAGED_DRAFT) },
  () => {
    const realText = readFileSync(REAL_STAGED_DRAFT, 'utf8');
    const selfRes = checkParity(realText, realText);
    assert.equal(selfRes.ok, true, JSON.stringify(selfRes.errors));

    assert.equal(checkParity(realText, realText.replace('&lt;32-char', '<32-char')).ok, false);
    assert.equal(checkParity(realText, realText.replace('1.04e-5', '9.99e-5')).ok, false);
    assert.equal(checkParity(realText, realText.replace('{4-10,20-29}', '{4-10}')).ok, false);
    assert.equal(checkParity(realText, realText.replace('CANDIDATE, NOT FROZEN', 'FROZEN')).ok, false);
    assert.equal(checkParity(realText, realText.replace('i5-11500T', 'i5-12500T')).ok, false);
  },
);

test('regression: catches unclosed/mismatched HTML tags, cross-paragraph braces, mutated JSX props, and duplicated scientific inline code', () => {
  const base = `---\ntitle: T\nexcerpt: E\npublishDate: 2027-01-01\n---\n\nimport Chart from './Chart.astro';\n\n`;

  const unclosedHtml = checkParity(base + 'Press <kbd>Esc</kbd>.\n', base + 'Press <kbd>Esc.\n');
  assert.equal(unclosedHtml.ok, false, 'Expected unclosed <kbd> HTML tag to fail MDX validity');

  const mismatchedHtml = checkParity(base + 'Use <b>bold</b>.\n', base + 'Use <b>bold</i>.\n');
  assert.equal(mismatchedHtml.ok, false, 'Expected mismatched <b></i> HTML tags to fail MDX validity');

  const crossParaBrace = checkParity(base + 'Start text.\n\nEnd text.\n', base + 'Start {broken.\n\nEnd } text.\n');
  assert.equal(crossParaBrace.ok, false, 'Expected cross-paragraph { ... } expression to fail MDX validity');

  const mutatedProps = checkParity(
    base + '<Chart threshold={0.05} label="Ettin-32M" />\n',
    base + '<Chart threshold={0.99} label="Fake" />\n',
  );
  assert.equal(mutatedProps.ok, false, 'Expected mutated JSX component props to fail parity');

  const dupSciInline = checkParity(
    base + 'Max diff was `1.04e-5`.\n',
    base + 'Max diff was `1.04e-5` and `1.04e-5`.\n',
  );
  assert.equal(dupSciInline.ok, false, 'Expected duplicated quantitative inline code `1.04e-5` to fail parity');
});

test('regression: prose lines like export X_TOKEN=... are not treated as ESM headers or imports', () => {
  const mdx = `---\ntitle: T\nexcerpt: E\npublishDate: 2027-01-01\n---\n\nimport Chart from './Chart.astro';\n\nexport X_TOKEN=abc is shell syntax, not ESM.\n\n## Next\n\nBody.\n`;
  const split = splitMdxHeaderAndSections(mdx);
  assert.deepEqual(split.imports, ["import Chart from './Chart.astro';"]);
  assert.equal(split.sections.length, 2);
  assert.match(split.sections[0].text, /export X_TOKEN=abc/);
  assert.ok(!split.header.includes('export X_TOKEN=abc'));
  const reworded = mdx.replace(
    'export X_TOKEN=abc is shell syntax, not ESM.',
    'Setting X_TOKEN=abc via export is shell syntax, not ESM.',
  );
  assert.equal(checkParity(mdx, reworded).ok, true);
});
