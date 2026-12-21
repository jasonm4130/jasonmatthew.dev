/**
 * Gives `<img src="/….svg">` in markdown its width and height, so the browser
 * reserves the chart's box before the file arrives. Astro's image pipeline leaves
 * public/ paths alone. An SVG that can't be read or has no viewBox fails the build.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const publicDir = new URL('../../public/', import.meta.url);

export function svgSize(svg) {
  const viewBox = svg.match(/<svg\b[^>]*?\sviewBox="([^"]+)"/)?.[1];
  const [, , width, height] = (viewBox ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  return width > 0 && height > 0 ? { width: Math.round(width), height: Math.round(height) } : null;
}

export default function rehypeSvgDimensions() {
  const visit = (node) => {
    const src = node.tagName === 'img' ? node.properties?.src : undefined;
    if (typeof src === 'string' && src.startsWith('/') && src.endsWith('.svg')) {
      const size = svgSize(readFileSync(fileURLToPath(new URL(`.${src}`, publicDir)), 'utf8'));
      if (!size) throw new Error(`rehype-svg-dimensions: no usable viewBox in ${src}`);
      Object.assign(node.properties, size);
    }
    node.children?.forEach(visit);
  };
  return visit;
}
