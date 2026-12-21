import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const script = join(process.cwd(), '../../scripts/check-contrast.mjs');
const css = readFileSync(join(process.cwd(), 'src/styles/global.css'), 'utf8');
const mediaAt = css.indexOf('@media (prefers-color-scheme: dark)');

function run(source: string) {
  const file = join(mkdtempSync(join(tmpdir(), 'contrast-')), 'global.css');
  writeFileSync(file, source);
  return execFileSync('node', [script, file], { encoding: 'utf8', stdio: 'pipe' });
}

describe('check-contrast system dark palette', () => {
  it('passes the real stylesheet', () => {
    expect(run(css)).toContain('contrast system dark: faint');
  });

  it('fails when the system palette drifts from the explicit one', () => {
    const drifted = css.slice(0, mediaAt) + css.slice(mediaAt).replace(/--ink: #\w+;/, '--ink: #ffffff;');
    expect(() => run(drifted)).toThrow(/dark palettes differ on --ink/);
  });

  it('fails when the system palette cannot be found', () => {
    const gone = css.replace('@media (prefers-color-scheme: dark)', '@media (prefers-color-scheme: no-preference)');
    expect(() => run(gone)).toThrow(/could not find/);
  });
});
