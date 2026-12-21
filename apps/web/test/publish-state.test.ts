import { afterEach, describe, expect, it, vi } from 'vitest';
import { isVisible } from '../src/utils/data-utils';

const past = new Date('2020-01-01');
const published = { data: { draft: false, publishDate: past } };
const scheduled = { data: { draft: false, publishDate: new Date('2999-01-01') } };
const draft = { data: { draft: true, publishDate: past } };
const noDraftLine = { data: { publishDate: past } };

afterEach(() => vi.unstubAllEnvs());

const stubBuild = (workersCi: string, branch: string) => {
  vi.stubEnv('DEV', false);
  vi.stubEnv('WORKERS_CI', workersCi);
  vi.stubEnv('WORKERS_CI_BRANCH', branch);
};

describe('isVisible', () => {
  it('shows scheduled posts on the dev server but never drafts', () => {
    stubBuild('', '');
    vi.stubEnv('DEV', true);
    expect(isVisible(scheduled)).toBe(true);
    expect(isVisible(draft)).toBe(false);
    expect(isVisible(noDraftLine)).toBe(false);
  });

  it.each([
    ['a local build', '', ''],
    ['a main Workers Build', '1', 'main'],
    ['a Workers Build with no branch', '1', ''],
    ['a branch name outside Workers Builds', '', 'feat/x'],
  ])('publishes only explicit non-drafts whose date has arrived in %s', (_name, workersCi, branch) => {
    stubBuild(workersCi, branch);
    expect(isVisible(published)).toBe(true);
    expect(isVisible(scheduled)).toBe(false);
    expect(isVisible(draft)).toBe(false);
    expect(isVisible(noDraftLine)).toBe(false);
  });

  it('shows everything in a non-main Workers Build', () => {
    stubBuild('1', 'feat/x');
    for (const entry of [published, scheduled, draft, noDraftLine]) expect(isVisible(entry)).toBe(true);
  });
});
