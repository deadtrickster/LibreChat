/**
 * draw.io cells as elements, hit-testing on the viewer's drawing, edits on the XML (S3) and the
 * line a person's own save is reported to the model as.
 */
import type { TMessage } from 'librechat-data-provider';
import { SelectionEditError } from '../contract';
import {
  CELL_ID_ATTR,
  diffDrawio,
  drawioBlockOf,
  drawioEditLine,
  drawioFence,
  drawioSelectable,
  makeDrawioDoc,
  modelOf,
  parseStyle,
} from '../adapters/drawio';
import type { DrawioDoc } from '../adapters/drawio';
import { drawioFixture } from '../testkit/fixtures';

const container = { message: 'msg-1', part: 0, block: 0 };
const arch = (): DrawioDoc => makeDrawioDoc(container, drawioFixture('architecture').xml);
const byPath = (doc: DrawioDoc) =>
  new Map(drawioSelectable.elements(doc).map((element) => [element.ref.path, element]));

/** The cell element (or its wrapper) with `id` in a document's model. */
function cellXml(doc: DrawioDoc, id: string): Element {
  const found = doc.model?.querySelector(`[id="${id}"]`);
  if (!found) {
    throw new Error(`no ${id}`);
  }
  return found;
}
const geometry = (doc: DrawioDoc, id: string) => {
  const holder = cellXml(doc, id);
  const cell = holder.nodeName === 'mxCell' ? holder : holder.querySelector('mxCell')!;
  return cell.querySelector('mxGeometry')!;
};
const parentOf = (doc: DrawioDoc, id: string) => {
  const holder = cellXml(doc, id);
  const cell = holder.nodeName === 'mxCell' ? holder : holder.querySelector('mxCell')!;
  return cell.getAttribute('parent');
};

describe('draw.io elements', () => {
  it('lists vertices as nodes, edges as edges and edge labels as labels', () => {
    const elements = byPath(arch());
    expect([...elements.keys()].sort()).toEqual(
      [
        'cell/api',
        'cell/e1',
        'cell/e2',
        'cell/e3',
        'cell/e3l',
        'cell/pg',
        'cell/redis',
        'cell/web',
      ].sort(),
    );
    expect(elements.get('cell/web')).toMatchObject({
      kind: 'node',
      label: 'Web',
      props: { text: 'Web', colour: '#dae8fc', position: [40, 40], size: [120, 60] },
    });
    expect(elements.get('cell/e1')).toMatchObject({
      kind: 'edge',
      label: 'REST',
      rels: { connects: ['cell/web', 'cell/api'] },
    });
    /* An edge with no words is named by its ends. */
    expect(elements.get('cell/e2')?.label).toBe('API -> Postgres');
    expect(elements.get('cell/e3l')).toMatchObject({ kind: 'label', label: 'cache' });
    /* A cell wrapped in an <object> takes its id and label from the wrapper. */
    expect(elements.get('cell/redis')).toMatchObject({ kind: 'node', label: 'Redis' });
    expect(elements.get('cell/e3')?.rels?.contains).toEqual(['cell/e3l']);
  });

  it('names the diagram by its page, and a default page name by nothing', () => {
    expect(drawioSelectable.heading(arch())).toEqual({
      name: 'architecture',
      title: 'drawio "architecture"',
    });
    const plain = makeDrawioDoc(
      container,
      drawioFixture('architecture').xml.replace('name="architecture"', 'name="Page-1"'),
    );
    expect(plain.name).toBe('diagram');
  });

  it('has no elements for a compressed page until the viewer hands over its model', () => {
    const compressed =
      '<mxfile><diagram id="d" name="x">7ZRNb4MwDIZ/DcdJBdq1PXa0Wy+TJk3apUc1BkgNSRVM6X797GDIR</diagram></mxfile>';
    const doc = makeDrawioDoc(container, compressed);
    expect(doc.model).toBeNull();
    expect(drawioSelectable.elements(doc)).toEqual([]);
    const read = makeDrawioDoc(container, compressed, {
      model: modelOf(drawioFixture('architecture').xml),
    });
    expect(drawioSelectable.elements(read).length).toBe(8);
  });
});

describe('draw.io hitTest', () => {
  it('resolves a click on a shape, on its label and on an edge to the cell', () => {
    const doc = arch();
    const { svg } = drawioFixture('architecture');
    const nodes = Array.from(svg.querySelectorAll(`[${CELL_ID_ATTR}="pg"]`));
    expect(nodes.length).toBe(2);
    for (const node of nodes) {
      const deepest = node.querySelector('*') ?? node;
      expect(drawioSelectable.hitTest(doc, { target: deepest })?.path).toBe('cell/pg');
    }
    const edge = svg.querySelector(`[${CELL_ID_ATTR}="e2"] path`);
    expect(drawioSelectable.hitTest(doc, { target: edge })?.path).toBe('cell/e2');
  });

  it('answers nothing for empty space, a cell gone from the model, or the root cells', () => {
    const doc = arch();
    expect(drawioSelectable.hitTest(doc, { target: null })).toBeNull();
    const stray = document.createElement('span');
    stray.setAttribute(CELL_ID_ATTR, 'nope');
    expect(drawioSelectable.hitTest(doc, { target: stray })).toBeNull();
    stray.setAttribute(CELL_ID_ATTR, '1');
    expect(drawioSelectable.hitTest(doc, { target: stray })).toBeNull();
  });
});

describe('draw.io inShape', () => {
  it('takes the shapes wholly inside a rubber band', () => {
    const refs = drawioSelectable.inShape!(arch(), {
      kind: 'rect',
      x: 150,
      y: 170,
      width: 300,
      height: 120,
    });
    expect(refs.map((ref) => ref.path)).toEqual(['cell/pg', 'cell/redis']);
  });

  it('takes the shapes inside a lasso', () => {
    const refs = drawioSelectable.inShape!(arch(), {
      kind: 'polygon',
      points: [
        [30, 30],
        [380, 30],
        [380, 110],
        [30, 110],
      ],
    });
    expect(refs.map((ref) => ref.path)).toEqual(['cell/web', 'cell/api']);
  });
});

describe('draw.io describe', () => {
  it('says where a shape is, what an edge joins, and gives the cell on `source`', () => {
    const doc = arch();
    const pg = drawioSelectable.describe(doc, { ...byPath(doc).get('cell/pg')!.ref }, 'source');
    expect(pg).toMatchObject({
      kind: 'node',
      label: 'Postgres',
      detail: 'at (160, 180) size 100x80',
    });
    expect(pg.excerpt?.[0][0]).toBe(13);
    expect(pg.excerpt?.[0][1]).toContain('<mxCell id="pg"');
    const e1 = drawioSelectable.describe(doc, byPath(doc).get('cell/e1')!.ref, 'ids');
    expect(e1.detail).toBe('(cell/web -> cell/api)');
    expect(e1.excerpt).toBeUndefined();
  });
});

describe('draw.io reanchor', () => {
  it('keeps a cell whose id survives and marks a removed one stale', () => {
    const doc = arch();
    const ref = byPath(doc).get('cell/api')!.ref;
    const { doc: next } = drawioSelectable.apply!(doc, [
      { op: 'relabel', path: 'cell/api', args: { text: 'Gateway' } },
    ]);
    expect(drawioSelectable.reanchor(ref, doc, next)).toEqual({ ...ref, version: 2 });
    const { doc: gone } = drawioSelectable.apply!(doc, [{ op: 'remove', path: 'cell/api' }]);
    expect(drawioSelectable.reanchor(ref, doc, gone)).toBe('stale');
  });
});

describe('draw.io apply', () => {
  it('relabels, escaping the words where the label is HTML', () => {
    const { doc, changed } = drawioSelectable.apply!(arch(), [
      { op: 'relabel', path: 'cell/pg', args: { text: 'Primary <DB>' } },
      { op: 'relabel', path: 'cell/redis', args: { text: 'Cache' } },
    ]);
    expect(changed).toEqual(['cell/pg', 'cell/redis']);
    expect(cellXml(doc, 'pg').getAttribute('value')).toBe('Primary &lt;DB&gt;');
    expect(byPath(doc).get('cell/pg')?.label).toBe('Primary <DB>');
    expect(cellXml(doc, 'redis').getAttribute('label')).toBe('Cache');
    expect(doc.version).toBe(2);
    /* The document is still the same kind of file, with its page name. */
    expect(doc.xml.startsWith('<mxfile')).toBe(true);
    expect(doc.xml).toContain('name="architecture"');
    expect(modelOf(doc.xml)).not.toBeNull();
  });

  it('restyles: sets, replaces and removes keys', () => {
    const { doc } = drawioSelectable.apply!(arch(), [
      {
        op: 'restyle',
        path: 'cell/web',
        args: { style: { fillColor: '#ff0000', fontStyle: 1, rounded: null } },
      },
    ]);
    const style = parseStyle(cellXml(doc, 'web').getAttribute('style'));
    expect(style.get('fillColor')).toBe('#ff0000');
    expect(style.get('fontStyle')).toBe('1');
    expect(style.has('rounded')).toBe(false);
    expect(byPath(doc).get('cell/web')?.props.font).toBe('bold');
  });

  it('moves by a delta or to a point, and resizes by size or factor', () => {
    const { doc } = drawioSelectable.apply!(arch(), [
      { op: 'move', path: 'cell/pg', args: { dx: 40, dy: -20 } },
      { op: 'move', path: 'cell/web', args: { x: 0, y: 0 } },
      { op: 'resize', path: 'cell/api', args: { factor: 1.5 } },
      { op: 'resize', path: 'cell/redis', args: { width: 200, height: 40 } },
    ]);
    const elements = byPath(doc);
    expect(elements.get('cell/pg')?.props.position).toEqual([200, 160]);
    expect(elements.get('cell/web')?.props.position).toEqual([0, 0]);
    expect(elements.get('cell/api')?.props.size).toEqual([180, 90]);
    expect(elements.get('cell/redis')?.props.size).toEqual([200, 40]);
  });

  it('puts two shapes in a new box, keeping where they stand on the page (S3)', () => {
    const before = byPath(arch());
    const { doc, changed } = drawioSelectable.apply!(arch(), [
      { op: 'relabel', path: 'cell/pg', args: { text: 'Primary DB' } },
      { op: 'relabel', path: 'cell/redis', args: { text: 'Cache' } },
      {
        op: 'add',
        path: 'cell/storage',
        args: {
          id: 'storage',
          label: 'Storage',
          x: 140,
          y: 160,
          width: 300,
          height: 120,
          style: 'swimlane;html=1;',
          contains: ['cell/pg', 'cell/redis'],
        },
      },
    ]);
    expect(changed).toEqual(['cell/pg', 'cell/redis', 'cell/storage']);
    expect(parentOf(doc, 'pg')).toBe('storage');
    expect(parentOf(doc, 'redis')).toBe('storage');
    /* Inside the box the geometry is relative to it; on the page nothing moved. */
    expect(geometry(doc, 'pg').getAttribute('x')).toBe('20');
    const after = byPath(doc);
    expect(after.get('cell/pg')?.props.position).toEqual(before.get('cell/pg')?.props.position);
    expect(after.get('cell/redis')?.props.position).toEqual(
      before.get('cell/redis')?.props.position,
    );
    expect(after.get('cell/storage')?.rels?.contains).toEqual(['cell/pg', 'cell/redis']);
    /* Every other cell is where it was. */
    for (const id of ['web', 'api', 'e1', 'e2', 'e3']) {
      expect(new XMLSerializer().serializeToString(cellXml(doc, id))).toBe(
        new XMLSerializer().serializeToString(cellXml(arch(), id)),
      );
    }
  });

  it('removes a cell with the edges that end on it and their labels', () => {
    const { doc, changed } = drawioSelectable.apply!(arch(), [{ op: 'remove', path: 'cell/api' }]);
    expect(changed.sort()).toEqual(
      ['cell/api', 'cell/e1', 'cell/e2', 'cell/e3', 'cell/e3l'].sort(),
    );
    expect([...byPath(doc).keys()].sort()).toEqual(['cell/pg', 'cell/redis', 'cell/web']);
  });

  it('connects two shapes, and replaces one cell by its XML', () => {
    const { doc, changed } = drawioSelectable.apply!(arch(), [
      { op: 'connect', path: 'cell/web', args: { target: 'cell/pg', label: 'reads' } },
      {
        op: 'replace',
        path: 'cell/api',
        args: {
          xml: '<mxCell id="api" value="Gateway" style="rhombus;" vertex="1" parent="1"><mxGeometry x="240" y="40" width="80" height="80" as="geometry"/></mxCell>',
        },
      },
    ]);
    const added = changed.find((path) => !['cell/api'].includes(path))!;
    expect(byPath(doc).get(added)).toMatchObject({
      kind: 'edge',
      label: 'reads',
      rels: { connects: ['cell/web', 'cell/pg'] },
    });
    expect(byPath(doc).get('cell/api')).toMatchObject({
      label: 'Gateway',
      props: { size: [80, 80] },
    });
  });

  it('refuses an undeclared op, a missing cell, bad arguments and a model it cannot read', () => {
    const doc = arch();
    const refused = (fn: () => unknown, code: string) => {
      try {
        fn();
      } catch (error) {
        expect(error).toBeInstanceOf(SelectionEditError);
        expect((error as SelectionEditError).code).toBe(code);
        return;
      }
      throw new Error('not refused');
    };
    refused(
      () => drawioSelectable.apply!(doc, [{ op: 'explode' as never, path: 'cell/pg' }]),
      'op',
    );
    refused(
      () => drawioSelectable.apply!(doc, [{ op: 'relabel', path: 'cell/zz', args: { text: 'x' } }]),
      'missing',
    );
    refused(() => drawioSelectable.apply!(doc, [{ op: 'relabel', path: 'cell/pg' }]), 'args');
    refused(
      () => drawioSelectable.apply!(doc, [{ op: 'resize', path: 'cell/e1', args: { width: 2 } }]),
      'args',
    );
    refused(
      () =>
        drawioSelectable.apply!(doc, [
          { op: 'move', path: 'cell/web', args: { parent: 'cell/web' } },
        ]),
      'args',
    );
    refused(
      () =>
        drawioSelectable.apply!({ ...doc, model: null }, [
          { op: 'relabel', path: 'cell/pg', args: { text: 'x' } },
        ]),
      'invalid',
    );
    /* Nothing was changed in place. */
    expect(cellXml(doc, 'pg').getAttribute('value')).toBe('Postgres');
  });
});

describe('a person edit, reported to the model', () => {
  it('names what moved, was renamed, added and removed', () => {
    const before = arch();
    const { doc: after } = drawioSelectable.apply!(before, [
      { op: 'move', path: 'cell/pg', args: { dx: 40, dy: 0 } },
      { op: 'relabel', path: 'cell/redis', args: { text: 'Cache' } },
      { op: 'remove', path: 'cell/e1' },
      { op: 'add', path: 'cell/n', args: { id: 'queue', label: 'Queue', x: 0, y: 300 } },
    ]);
    const line = drawioEditLine('architecture', 2, 3, diffDrawio(before, after));
    expect(line.split('\n')).toEqual([
      'edited diagram "architecture" v2 -> v3',
      '- moved cell/pg "Postgres" by (40, 0) to (200, 180)',
      '- relabelled cell/redis "Cache" "Redis" -> "Cache"',
      '- added cell/queue "Queue"',
      '- removed cell/e1 "REST"',
    ]);
  });

  it('says a save that changed nothing', () => {
    expect(drawioEditLine('architecture', 1, 2, diffDrawio(arch(), arch()))).toBe(
      'edited diagram "architecture" v1 -> v2 (saved unchanged)',
    );
  });
});

describe('draw.io in a message', () => {
  const xml = drawioFixture('architecture').xml.trim();
  const text = `First:\n\n\`\`\`drawio\n<mxGraphModel><root><mxCell id="0"/></root></mxGraphModel>\n\`\`\`\n\nSecond:\n\n\`\`\`drawio\n${xml}\n\`\`\`\n`;

  it('finds each fence and which one holds a diagram', () => {
    expect(drawioFence(text, 1)?.trim()).toBe(xml);
    expect(drawioBlockOf(text, xml)).toBe(1);
    expect(drawioBlockOf(text, '<nope/>')).toBe(0);
  });

  it('loads the diagram a container names from the conversation', () => {
    const messages = [
      { messageId: 'msg-1', content: [{ type: 'text', text }] } as unknown as TMessage,
    ];
    const doc = drawioSelectable.fromMessages!({ message: 'msg-1', part: 0, block: 1 }, messages);
    expect(doc?.name).toBe('architecture');
    expect(drawioSelectable.elements(doc!).length).toBe(8);
    expect(drawioSelectable.fromMessages!({ artifact: 'a' }, messages)).toBeNull();
  });

  it('calls shapes shapes on the chip', () => {
    const entry = (path: string, kind: 'node' | 'edge') => ({
      ref: { type: 'drawio', container, version: 1, path },
      kind,
      label: path,
    });
    expect(drawioSelectable.chip!([entry('cell/pg', 'node'), entry('cell/redis', 'node')])).toBe(
      '2 shapes',
    );
    expect(drawioSelectable.chip!([entry('cell/pg', 'node')])).toBe('1 shape');
    expect(drawioSelectable.chip!([entry('cell/pg', 'node'), entry('cell/e1', 'edge')])).toBeNull();
  });
});
