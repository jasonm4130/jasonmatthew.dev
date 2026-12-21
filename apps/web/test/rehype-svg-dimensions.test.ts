import { describe, expect, it } from 'vitest';
import rehypeSvgDimensions, { svgSize } from '../src/plugins/rehype-svg-dimensions.mjs';

describe('rehype-svg-dimensions', () => {
  it('reads the size from the viewBox', () => {
    expect(svgSize('<svg width="569pt" viewBox="0 0 569.04 316.24">')).toEqual({ width: 569, height: 316 });
    expect(svgSize('<svg width="10">')).toBeNull();
  });

  it('sizes local SVG images only', () => {
    const local = { tagName: 'img', properties: { src: '/images/blog/s3-vectors-architecture.svg' } };
    const remote = { tagName: 'img', properties: { src: 'https://example.com/a.svg' } };
    rehypeSvgDimensions()({ children: [local, remote] });
    expect(local.properties).toMatchObject({ width: 760, height: 480 });
    expect(remote.properties).not.toHaveProperty('width');
  });
});
