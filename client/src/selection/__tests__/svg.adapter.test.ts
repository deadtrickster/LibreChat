/**
 * The svg type against the shared conformance suite: elements, hit-testing, description and
 * re-anchoring across a version where one element is gone.
 */
import { svgSelectable, makeSvgDoc, annotateSvg, SVG_SEL_PATH_ATTR } from '../adapters/svg';

const LOGO =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><title>Shop logo</title>' +
  '<rect id="bg" width="100" height="50"/><g><circle r="5"/></g><text id="name">Alex</text></svg>';
const container = { message: 'm1', part: 0, block: 0 };

test('lists, hits, describes and names the drawing', () => {
  const doc = makeSvgDoc(container, LOGO, 1);
  expect(svgSelectable.elements(doc).map((one) => [one.ref.path, one.kind, one.label])).toEqual([
    ['node/bg', 'node', 'bg'],
    ['node/n1', 'node', 'g n1'],
    ['node/n2', 'node', 'circle n2'],
    ['label/name', 'label', 'Alex'],
  ]);
  const host = document.createElement('div');
  host.innerHTML = annotateSvg(LOGO);
  const circle = host.querySelector('circle')!;
  expect(circle.getAttribute(SVG_SEL_PATH_ATTR)).toBe('node/n2');
  expect(svgSelectable.hitTest(doc, { target: circle })?.path).toBe('node/n2');
  expect(svgSelectable.hitTest(doc, { target: host })).toBeNull();
  const described = svgSelectable.describe(doc, svgSelectable.elements(doc)[0].ref, 'source');
  expect(described.excerpt?.[0][1]).toContain('<rect id="bg"');
  expect(svgSelectable.heading(doc)).toEqual({ name: 'Shop logo', title: 'svg "Shop logo"' });
});

test('a ref survives a version that keeps its element, and goes stale when it is gone', () => {
  const v1 = makeSvgDoc(container, LOGO, 1);
  const v2 = makeSvgDoc(container, LOGO.replace('<rect id="bg" width="100" height="50"/>', ''), 2);
  const [bg, , , name] = svgSelectable.elements(v1).map((one) => one.ref);
  expect(svgSelectable.reanchor(bg, v1, v2)).toBe('stale');
  expect(svgSelectable.reanchor(name, v1, v2)).toEqual({ ...name, version: 2 });
});

test('reads the newest stored version from the messages', () => {
  const messages = [
    {
      messageId: 'm1',
      text: '',
      content: [{ type: 'text', text: '```svg\n' + LOGO + '\n```' }],
      metadata: { svgVersions: { '0:0': { versions: [{ text: LOGO.replace('Alex', 'Sam') }] } } },
    },
  ];
  const doc = svgSelectable.fromMessages!(container, messages as never)!;
  expect(doc.version).toBe(2);
  expect(doc.source).toContain('Sam');
});
