import { JSDOM } from 'jsdom';
import {
  applySvgEdits,
  describeSvgElement,
  reanchorSvgPath,
  svgElements,
  svgFence,
  svgHeading,
} from './svgSelectable';
import type { SvgParser } from './svgSelectable';

const { window } = new JSDOM('');
const parser: SvgParser = {
  parse: (source) => new window.DOMParser().parseFromString(source, 'image/svg+xml'),
  serialize: (node) => new window.XMLSerializer().serializeToString(node),
};

const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100">
<title>Shop logo</title>
<rect id="bg" x="0" y="0" width="200" height="100" fill="#eee"/>
<g id="mark"><circle cx="40" cy="50" r="20" style="fill: red; stroke: black"/><path d="M0 0L10 10"/></g>
<text id="name" x="80" y="55"><tspan>Alex</tspan><tspan> shop</tspan></text>
<ellipse cx="150" cy="50" rx="10" ry="5"/>
</svg>`;

const elementOf = (source: string, path: string) =>
  svgElements(parser.parse(source)).find((one) => one.path === path)?.element;

describe('svg elements', () => {
  it('lists drawables in order, by own id or position, text as labels', () => {
    const list = svgElements(parser.parse(LOGO)).map((one) => [one.path, one.label]);
    expect(list).toEqual([
      ['node/bg', 'bg'],
      ['node/mark', 'mark'],
      ['node/n2', 'circle n2'],
      ['node/n3', 'path n3'],
      ['label/name', 'Alex shop'],
      ['node/n5', 'ellipse n5'],
    ]);
  });

  it('finds the nth fence and names the drawing by its title', () => {
    const text = 'a\n```svg\n<svg/>\n```\nb\n```svg\n' + LOGO + '\n```';
    expect(svgFence(text, 1)).toBe(LOGO);
    expect(svgFence(text, 2)).toBeNull();
    expect(svgHeading(LOGO, parser)).toEqual({ name: 'Shop logo', title: 'svg "Shop logo"' });
  });

  it('is empty for a source that is not SVG', () => {
    expect(svgElements(parser.parse('<html/>'))).toEqual([]);
  });
});

describe('svg edits', () => {
  it('restyles through attributes and drops the same property from the inline style', () => {
    const out = applySvgEdits(
      LOGO,
      [{ op: 'restyle', path: 'node/n2', style: { fill: '#00f' } }],
      parser,
    );
    const circle = elementOf(out.source, 'node/n2')!;
    expect(circle.getAttribute('fill')).toBe('#00f');
    expect(circle.getAttribute('style')).toBe('stroke: black');
    expect(out.changed).toEqual(['node/n2']);
  });

  it('relabels a text element in its first span', () => {
    const out = applySvgEdits(
      LOGO,
      [{ op: 'relabel', path: 'label/name', text: 'Sam & Co' }],
      parser,
    );
    expect(elementOf(out.source, 'label/name')!.textContent).toBe('Sam & Co');
    expect(() =>
      applySvgEdits(LOGO, [{ op: 'relabel', path: 'node/bg', text: 'x' }], parser),
    ).toThrow('relabel takes a text element');
  });

  it('moves by a translate and resizes by own size attributes where it can', () => {
    const out = applySvgEdits(
      LOGO,
      [
        { op: 'move', path: 'node/mark', text: '10,-5' },
        { op: 'resize', path: 'node/bg', text: '0.5' },
        { op: 'resize', path: 'node/n5', text: '2,3' },
        { op: 'resize', path: 'node/n3', text: '2' },
      ],
      parser,
    );
    expect(elementOf(out.source, 'node/mark')!.getAttribute('transform')).toBe('translate(10 -5)');
    expect(elementOf(out.source, 'node/bg')!.getAttribute('width')).toBe('100');
    expect(elementOf(out.source, 'node/n5')!.getAttribute('ry')).toBe('15');
    expect(elementOf(out.source, 'node/n3')!.getAttribute('transform')).toBe('scale(2 2)');
    expect(() =>
      applySvgEdits(LOGO, [{ op: 'move', path: 'node/bg', text: 'left' }], parser),
    ).toThrow('move needs text');
  });

  it('removes and replaces elements, or the whole drawing', () => {
    const removed = applySvgEdits(LOGO, [{ op: 'remove', path: 'node/bg' }], parser);
    expect(reanchorSvgPath(removed.source, 'node/bg', parser)).toBe(false);
    expect(reanchorSvgPath(removed.source, 'label/name', parser)).toBe(true);
    const replaced = applySvgEdits(
      LOGO,
      [{ op: 'replace', path: 'node/bg', text: '<rect id="bg2" width="5" height="5"/>' }],
      parser,
    );
    expect(elementOf(replaced.source, 'node/bg2')).toBeDefined();
    const whole = applySvgEdits(
      LOGO,
      [
        {
          op: 'replace',
          text: '<svg xmlns="http://www.w3.org/2000/svg"><circle id="c" r="1"/></svg>',
        },
      ],
      parser,
    );
    expect(svgElements(parser.parse(whole.source)).map((one) => one.path)).toEqual(['node/c']);
    expect(() => applySvgEdits(LOGO, [{ op: 'replace', text: '<b/>' }], parser)).toThrow(
      'whole <svg>',
    );
  });

  it('refuses an unknown path or op, and a source that is not SVG', () => {
    expect(() => applySvgEdits(LOGO, [{ op: 'remove', path: 'node/zz' }], parser)).toThrow(
      'node/zz is not an element',
    );
    expect(() => applySvgEdits(LOGO, [{ op: 'connect', path: 'node/bg' }], parser)).toThrow(
      'svg does not support connect',
    );
    expect(() => applySvgEdits('<html/>', [], parser)).toThrow('not an SVG');
  });

  it('describes an element with its own markup', () => {
    const d = describeSvgElement(LOGO, 'node/bg', parser)!;
    expect(d.kind).toBe('node');
    expect(d.excerpt[0][1]).toContain('<rect id="bg"');
  });
});
