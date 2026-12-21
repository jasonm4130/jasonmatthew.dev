// Remap `:::` container directives (parsed by remark-directive) to the notebook's
// single callout treatment — <aside class="callout"> with a <div class="co-label">
// heading, styled mono + coral in global.css (no multicolor, no per-type variants).
//
// Convention: `:::note[Label]` — the `[Label]` becomes the co-label. Without a label
// the directive name is used, capitalised (`:::warn` → "Warn"). A `label="…"`
// attribute is honoured as a fallback. Dependency-free hand-walk; the aside is built
// with `data.hName`/`hProperties` (the mdast → hast extension point).

function toText(node) {
  if (typeof node.value === 'string') return node.value;
  if (Array.isArray(node.children)) return node.children.map(toText).join('');
  return '';
}

function capitalise(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

// remark-directive also reads ordinary prose as directives (`1:1`, `re:Invent`,
// `3:56`). Only `:::` containers are used here, so text and leaf directives go back
// to their source text. Label children stay as nodes, keeping their formatting.
function restore(node, source) {
  const { start, end } = node.position;
  const slice = (from, to) => ({
    type: 'text',
    value: source.slice(from.offset, to.offset),
    position: { start: from, end: to },
  });
  const label = node.children ?? [];
  if (!label.length) return [slice(start, end)];
  return [slice(start, label[0].position.start), ...label, slice(label.at(-1).position.end, end)];
}

// Joins the restored pieces to their neighbours, so `1:1` is one word again (the
// reading-time plugin counts words per text node).
function mergeText(nodes) {
  const out = [];
  for (const node of nodes) {
    const last = out.at(-1);
    if (node.type === 'text' && last?.type === 'text') {
      // Keeps the span: an enclosing directive label is sliced by its positions.
      out[out.length - 1] = {
        type: 'text',
        value: last.value + node.value,
        position: { start: last.position.start, end: node.position.end },
      };
    } else {
      out.push(node);
    }
  }
  return out;
}

function transform(node, source) {
  if (!Array.isArray(node.children)) return;
  // Children first, so a `1:1` inside a callout label is restored before it is read.
  for (const child of node.children) transform(child, source);

  if (node.children.some((c) => c.type === 'textDirective' || c.type === 'leafDirective')) {
    node.children = mergeText(
      node.children.flatMap((c) => {
        if (c.type === 'textDirective') return restore(c, source);
        // A leaf directive is a block, so its text needs a paragraph around it.
        if (c.type === 'leafDirective') return [{ type: 'paragraph', children: restore(c, source) }];
        return [c];
      }),
    );
  }

  for (const child of node.children) {
    if (child.type === 'containerDirective') {
      const kids = Array.isArray(child.children) ? child.children : [];
      const first = kids[0];
      let label;
      let body = kids;
      if (first && first.data && first.data.directiveLabel) {
        label = toText(first);
        body = kids.slice(1);
      } else if (child.attributes && child.attributes.label) {
        label = child.attributes.label;
      } else {
        label = capitalise(child.name ?? 'Note');
      }
      child.data = { ...(child.data ?? {}), hName: 'aside', hProperties: { className: ['callout'] } };
      child.children = [
        {
          type: 'calloutLabel',
          data: { hName: 'div', hProperties: { className: ['co-label'] } },
          children: [{ type: 'text', value: label }],
        },
        ...body,
      ];
    }
  }
}

export default function remarkCallouts() {
  return (tree, file) => transform(tree, String(file.value));
}
