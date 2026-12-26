import fs from 'node:fs';
import path from 'node:path';

const dir = path.join(__dirname, 'fixtures');

/** A diagram the mermaid render service drew (mermaid 11.17.2), as source and SVG. */
export function fixture(name: string, prefix?: string): { source: string; svg: Element } {
  const source = fs.readFileSync(path.join(dir, `${name}.mmd`), 'utf8');
  let text = fs.readFileSync(path.join(dir, `${name}.svg`), 'utf8');
  if (prefix) {
    /* The chat draws with its own root id; every node id carries it as a prefix. */
    text = text.replaceAll('mermaid-render', prefix);
  }
  const svg = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
  return { source, svg };
}

/** A draw.io page as the fence holds it, and the drawing the viewer page made of it. */
export function drawioFixture(name: string): { xml: string; svg: Element } {
  const xml = fs.readFileSync(path.join(dir, `${name}.drawio`), 'utf8');
  /* The viewer's drawing holds HTML labels: it is read the way the page holds it, as HTML. */
  const host = document.createElement('div');
  host.innerHTML = fs.readFileSync(path.join(dir, `${name}.drawio.svg`), 'utf8');
  return { xml, svg: host.firstElementChild as Element };
}

/** A markdown source and the reply's rendering of it. */
export function textFixture(name: string): { source: string; root: Element } {
  const source = fs.readFileSync(path.join(dir, `${name}.md`), 'utf8');
  const root = document.createElement('div');
  root.innerHTML = fs.readFileSync(path.join(dir, `${name}.html`), 'utf8');
  document.body.appendChild(root);
  return { source, root };
}
