/**
 * Text against the Selectable contract (S6): blocks of a markdown source, hit-tested on the
 * reply's rendering of it.
 */
import { makeTextDoc, textSelectable } from '../adapters/text';
import type { TextDoc } from '../adapters/text';
import { runSelectableConformance } from '../testkit/conformance';
import { textFixture } from '../testkit/fixtures';

const container = { artifact: 'readme_text/markdown_README_msg-1' };

/** Which rendered block each source block is drawn as. */
const DRAWN: Record<string, string> = {
  'span/L1-L1': 'h1',
  'span/L3-L4': 'p',
  'span/L6-L6': 'h2',
  'span/L8-L8': 'li:nth-of-type(1)',
  'span/L9-L9': 'li:nth-of-type(2)',
  'span/L11-L11': 'p:nth-of-type(2)',
  'span/L13-L16': 'pre',
  'span/L18-L18': 'blockquote p',
};

const docOf = (source: string): TextDoc => {
  const { root } = textFixture('readme');
  return makeTextDoc(container, source, 'README', { root });
};

runSelectableConformance(textSelectable, [
  {
    name: 'readme',
    doc: () => docOf(textFixture('readme').source),
    drawnNode: (doc, element) => {
      const selector = DRAWN[element.ref.path];
      return selector
        ? (doc.root?.querySelector(`:scope > ${selector}`) ??
            doc.root?.querySelector(selector) ??
            null)
        : null;
    },
    without: () => {
      const source = textFixture('readme').source.replace(/^The \*\*fastest\*\*.*\n\n/m, '');
      return { doc: makeTextDoc(container, source, 'README'), path: 'span/L11-L11' };
    },
  },
]);
