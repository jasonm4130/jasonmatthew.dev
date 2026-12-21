// remark-directive with only the `:::` container syntax switched on. Its text and
// leaf forms also match ordinary prose (`1:1`, `re:Invent`, `3:56`), which then
// renders as an empty <div>. Not registering them leaves that prose to markdown.

import { directive } from 'micromark-extension-directive';
import { directiveFromMarkdown, directiveToMarkdown } from 'mdast-util-directive';

// The package only exports the whole extension. Of its two `:` flow constructs, the
// container is the `concrete` one.
function containerOnly() {
  const containers = [directive().flow[58]].flat().filter((construct) => construct.concrete);
  if (containers.length !== 1) {
    throw new Error('micromark-extension-directive changed shape: cannot pick out the container construct');
  }
  return { flow: { 58: containers[0] } };
}

export default function remarkContainerDirective() {
  const data = this.data();
  (data.micromarkExtensions ??= []).push(containerOnly());
  (data.fromMarkdownExtensions ??= []).push(directiveFromMarkdown());
  (data.toMarkdownExtensions ??= []).push(directiveToMarkdown());
}
