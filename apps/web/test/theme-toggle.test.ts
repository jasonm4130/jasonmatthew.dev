import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import source from '../src/scripts/theme-toggle.js?raw';

/** Run the pre-paint script against a fake DOM whose storage always throws. */
function load(storage: 'blocked' | 'read-only') {
  const attrs = new Map<string, string>();
  const handlers: Record<string, () => void> = {};
  const fail = () => {
    throw new Error('SecurityError');
  };
  const toggle = {
    setAttribute: () => {},
    addEventListener: (type: string, fn: () => void) => (handlers[type] = fn),
  };
  const context = {
    window: { matchMedia: () => ({ matches: false, addEventListener: () => {} }) },
    document: {
      documentElement: {
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        removeAttribute: (k: string) => attrs.delete(k),
      },
      getElementById: () => toggle,
      addEventListener: (type: string, fn: () => void) => (handlers[type] = fn),
    },
  };
  Object.defineProperty(context, 'localStorage', {
    get: storage === 'blocked' ? fail : () => ({ getItem: () => 'light', setItem: fail }),
  });
  runInNewContext(source, context);
  handlers['astro:page-load']();
  return { attrs, handlers };
}

describe('theme toggle without usable storage', () => {
  it.each(['blocked', 'read-only'] as const)('still toggles and keeps the choice when storage is %s', (storage) => {
    const { attrs, handlers } = load(storage);
    handlers.click();
    expect(attrs.get('data-theme')).toBe('dark');
    handlers['astro:after-swap']();
    expect(attrs.get('data-theme')).toBe('dark');
    handlers.click();
    expect(attrs.get('data-theme')).toBe('light');
  });
});
