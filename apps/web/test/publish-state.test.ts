import { afterEach, describe, expect, it, vi } from 'vitest';
import { isPublished } from '../src/utils/data-utils';

const scheduled = { data: { draft: false, publishDate: new Date('2999-01-01') } };

afterEach(() => vi.unstubAllEnvs());

describe('isPublished', () => {
  it('shows scheduled posts on the dev server but never drafts', () => {
    vi.stubEnv('DEV', true);
    expect(isPublished(scheduled)).toBe(true);
    expect(isPublished({ data: { ...scheduled.data, draft: true } })).toBe(false);
  });

  it('hides scheduled posts in a build', () => {
    vi.stubEnv('DEV', false);
    expect(isPublished(scheduled)).toBe(false);
    expect(isPublished({ data: { publishDate: new Date('2020-01-01') } })).toBe(true);
  });
});
