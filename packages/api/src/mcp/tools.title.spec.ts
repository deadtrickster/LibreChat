import { Constants } from 'librechat-data-provider';
import { mcpToolDisplayTitle } from './utils';
import { formatMCPServerTools } from './tools';

describe('mcpToolDisplayTitle', () => {
  it('prefers the tool title, then annotations.title', () => {
    expect(mcpToolDisplayTitle({ title: 'Render SCAD', annotations: { title: 'Other' } })).toBe(
      'Render SCAD',
    );
    expect(mcpToolDisplayTitle({ annotations: { title: 'Render SCAD' } })).toBe('Render SCAD');
  });

  it('is undefined when neither names the tool', () => {
    expect(mcpToolDisplayTitle({})).toBeUndefined();
    expect(mcpToolDisplayTitle({ title: '   ' })).toBeUndefined();
  });
});

describe('formatMCPServerTools titles', () => {
  it('carries the server-given title onto the catalog entry', () => {
    const catalog = formatMCPServerTools('cad', [
      { name: 'render_scad', title: 'Render SCAD' },
      { name: 'measure', annotations: { title: 'Measure model' } },
      { name: 'plain' },
    ]);
    const entries = Object.values(catalog);
    const titleOf = (toolName: string) =>
      entries.find(
        (entry) => entry.function.name.split(Constants.mcp_delimiter)[0] === toolName,
      )?.title;
    expect(titleOf('render_scad')).toBe('Render SCAD');
    expect(titleOf('measure')).toBe('Measure model');
    expect(titleOf('plain')).toBeUndefined();
  });
});
