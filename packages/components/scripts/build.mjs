// Builds dist/components.mjs (ES module) and dist/components.js (classic script that sets
// globalThis.LetibotComponents, for MCP App frames and artifactd pages), plus SHA256SUMS.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(root, 'src', 'components.js'), 'utf8');
const dist = path.join(root, 'dist');
fs.mkdirSync(dist, { recursive: true });

const classic = `(function () {\n${src.replace(/^export (const|function) /gm, '$1 ')}\n})();\n`;
if (/^\s*(import|export)\s/m.test(classic)) throw new Error('classic build still has import or export');

fs.writeFileSync(path.join(dist, 'components.mjs'), src);
fs.writeFileSync(path.join(dist, 'components.js'), classic);
const sums = ['components.mjs', 'components.js']
  .map((f) => `${createHash('sha256').update(fs.readFileSync(path.join(dist, f))).digest('hex')}  ${f}`)
  .join('\n');
fs.writeFileSync(path.join(dist, 'SHA256SUMS'), `${sums}\n`);
console.log(sums);
