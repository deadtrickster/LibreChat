const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

/** Upstream's exhibits router at `/api/artifacts` authenticates every path and reads any segment
 *  as an id, so the fork's artifact routes are mounted ahead of it. */
describe('artifact route order', () => {
  const source = readFileSync(resolve(__dirname, 'index.js'), 'utf8');
  const at = (mount) => {
    const index = source.indexOf(mount);
    expect(index).toBeGreaterThan(-1);
    return index;
  };

  it('mounts the gallery and the share routes before the exhibits router', () => {
    const exhibits = at("app.use('/api/artifacts', routes.exhibits)");
    expect(at("app.use('/api/artifacts/gallery', routes.artifactsGallery)")).toBeLessThan(exhibits);
    expect(at("app.use('/api/artifacts', routes.artifactsShare)")).toBeLessThan(exhibits);
  });
});
