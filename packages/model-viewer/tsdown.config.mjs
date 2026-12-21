import path from 'node:path';
import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: { index: 'src/index.ts' },
  format: ['esm'],
  platform: 'browser',
  dts: { oxc: true },
  outDir: 'dist',
  sourcemap: true,
  checks: { circularDependency: true },
  // The package ships one ES module; three stays a peer the consuming app provides.
  fixedExtension: true,
  deps: {
    neverBundle: (id) => !id.startsWith('.') && !path.isAbsolute(id),
    onlyBundle: false,
  },
});
