import { describe, it, expect, beforeAll } from 'vitest';
import { createMarkdownProcessor, isUnifiedProcessor, type MarkdownRenderer } from '@astrojs/markdown-remark';
import config from '../astro.config.mjs';

// Parses real markdown through Astro's processor with the site's own remark plugin
// list, so what the directive parser actually emits (and the plugin order) is under test.
let processor: MarkdownRenderer;
beforeAll(async () => {
  const { processor: siteProcessor } = config.markdown!;
  if (!siteProcessor || !isUnifiedProcessor(siteProcessor)) throw new Error('expected the unified() processor');
  processor = await createMarkdownProcessor({
    remarkPlugins: siteProcessor.options.remarkPlugins,
    syntaxHighlight: false,
  });
});

const render = async (markdown: string) => (await processor.render(markdown)).code;

describe('directive syntax in prose', () => {
  it.each(['A 1:1 meeting.', 'At re:Invent this year.', 'It ran in 3:56 flat.', 'A :word[label]{a=b} here.'])(
    'keeps the source text of %s',
    async (source) => {
      expect(await render(source)).toBe(`<p>${source}</p>`);
    },
  );

  it('leaves brackets after a colon word to markdown', async () => {
    expect(await render('A :word[*big* 1:1]{a=b} here.')).toBe('<p>A :word[<em>big</em> 1:1]{a=b} here.</p>');
    expect(await render('At re:Invent[link](url).')).toBe('<p>At re:Invent<a href="url">link</a>.</p>');
    const footnoted = await render('At re:Invent[^1].\n\n[^1]: Las Vegas.');
    expect(footnoted).toContain('At re:Invent<sup class="sn-ref">1</sup>');
    expect(footnoted).toContain('Las Vegas.');
  });

  it('leaves leaf directive syntax as its own paragraph', async () => {
    expect(await render('Before.\n\n::x\n\nAfter.')).toBe('<p>Before.</p>\n<p>::x</p>\n<p>After.</p>');
  });

  it('keeps colons in headings, lists, quotes and footnotes', async () => {
    const html = await render('## The 1:1\n\n- a 2:1 split\n\n> re:Invent[^1]\n\n[^1]: At 3:56.');
    for (const text of ['The 1:1', 'a 2:1 split', 're:Invent', 'At 3:56.']) expect(html).toContain(text);
    expect(html).not.toContain('<div></div>');
  });

  it('counts a ratio as one word', async () => {
    const { metadata } = await processor.render('A 1:1 meeting.');
    expect(metadata.frontmatter.words).toBe(3);
  });

  it('still turns :::note[Label] into a callout, with prose colons in label and body', async () => {
    const html = await render(':::note[The 1:1]\nSeen at re:Invent.\n:::');
    expect(html).toContain('<aside class="callout"><div class="co-label">The 1:1</div>');
    expect(html).toContain('<p>Seen at re:Invent.</p>');
  });
});
