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
