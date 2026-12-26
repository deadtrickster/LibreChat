#!/usr/bin/env node
/*
 * Chrome 83 guard for the built /tv chunk: its JS must parse as ES2020 (acorn, the parser
 * es-check uses) and call no newer built-ins; its CSS must avoid selectors and properties
 * Chrome 83 lacks. Usage: node scripts/check-tv-chunk.cjs [distDir]
 */
const fs = require('fs');
const path = require('path');
const acorn = require('acorn');

const dist = path.resolve(process.argv[2] || path.join(__dirname, '..', 'dist'));
const assets = path.join(dist, 'assets');

const JS_BANNED = [
  [/\.replaceAll\(/, 'String#replaceAll (Chrome 85)'],
  [/\.at\(/, 'Array#at / String#at (Chrome 92)'],
  [/Object\.hasOwn\(/, 'Object.hasOwn (Chrome 93)'],
  [/structuredClone\(/, 'structuredClone (Chrome 98)'],
  [/\.findLast(?:Index)?\(/, 'Array#findLast (Chrome 97)'],
  [/AbortSignal\.timeout\(/, 'AbortSignal.timeout (Chrome 103)'],
  [/Promise\.any\(/, 'Promise.any (Chrome 85)'],
];

const CSS_BANNED = [
  [/(?:^|[;{\s])inset\s*:/, 'inset (Chrome 87)'],
  [/:is\(/, ':is() (Chrome 88)'],
  [/:where\(/, ':where() (Chrome 88)'],
  [/:has\(/, ':has() (Chrome 105)'],
  [/aspect-ratio\s*:/, 'aspect-ratio (Chrome 88)'],
  [/@container/, 'container queries (Chrome 105)'],
  [/@layer/, 'cascade layers (Chrome 99)'],
  [/\boklch\(|\boklab\(|color-mix\(/, 'modern colour functions'],
];

function main() {
  if (!fs.existsSync(assets)) {
    console.error(`no ${assets}; build the client first`);
    process.exit(2);
  }
  const files = fs.readdirSync(assets).filter((f) => /^tv\.[\w-]+\.(?:js|css)$/.test(f));
  const js = files.filter((f) => f.endsWith('.js'));
  if (!js.length) {
    console.error('no tv chunk in the build (expected assets/tv.<hash>.js)');
    process.exit(2);
  }
  const problems = [];
  for (const file of files) {
    const code = fs.readFileSync(path.join(assets, file), 'utf8');
    if (file.endsWith('.js')) {
      try {
        acorn.parse(code, { ecmaVersion: 2020, sourceType: 'module' });
      } catch (err) {
        problems.push(`${file}: not ES2020: ${err.message}`);
      }
      for (const [re, what] of JS_BANNED) {
        if (re.test(code)) {
          problems.push(`${file}: uses ${what}`);
        }
      }
    } else {
      for (const [re, what] of CSS_BANNED) {
        if (re.test(code)) {
          problems.push(`${file}: uses ${what}`);
        }
      }
    }
    console.log(`checked ${file} (${code.length} bytes)`);
  }
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  console.log(`tv chunk ok for Chrome 83: ${files.join(', ')}`);
}

main();
