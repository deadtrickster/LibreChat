import { cadRenderLocation, parseCadToolResult, toolNameBase } from '../cadToolResult';
import { parseCadEditResult } from '~/selection/SelectionEditEcho';
import { cadVersionNumber } from 'librechat-data-provider';

describe('cad-mcp tool results on the card', () => {
  it('reads the model and version lines a render writes', () => {
    const output =
      'Rendered bracket: 1234 triangles, 60 x 40 x 5 mm.\n' +
      'model_id: me301aa98093e\nversion: v1\nmesh_sha256: abc\n' +
      'edit it later with cad_edit on this model_id instead of rendering from scratch';
    expect(parseCadToolResult(output)).toEqual({ modelId: 'me301aa98093e', version: 1 });
  });

  it('reads a versioned JSON answer', () => {
    expect(
      parseCadToolResult('{"ok":true,"model_id":"mabc123","version":"v4","changed":[]}'),
    ).toEqual({ modelId: 'mabc123', version: 4 });
    expect(parseCadToolResult('{"ok":true,"latest":"v3","versions":[]}')).toBeNull();
    expect(parseCadToolResult('not a cad result')).toBeNull();
  });

  it('matches the render tools whatever MCP server suffix the fork appends', () => {
    const output = 'model_id: me301aa98093e\nversion: v2';
    expect(toolNameBase('cad_build123d_mcp_cadlive')).toBe('cad_build123d');
    expect(cadRenderLocation('cad_build123d_mcp_cadlive', output)).toEqual({
      modelId: 'me301aa98093e',
      version: 2,
    });
    expect(cadRenderLocation('cad_build123d', output)).not.toBeNull();
    expect(cadRenderLocation('cad_edit_mcp_cadlive', output)).toBeNull();
    expect(cadRenderLocation('read_file', output)).toBeNull();
    expect(cadRenderLocation('cad_build123d_mcp_cadlive', 'no model here')).toBeNull();
  });

  it('reads a landed CAD selection edit report', () => {
    const output = JSON.stringify({
      ok: true,
      target: 'cad:c:me301aa98093e',
      type: 'cad',
      from: 3,
      version: 4,
      changed: ['body/bracket/face/1', 'body/bracket/face/2'],
      also_changed: ['3 holes'],
      op_not_met: { op: 'hole', asked: { d: 6 }, measured: { d: 5 }, message: 'asked hole' },
    });
    expect(parseCadEditResult(output)).toEqual({
      modelId: 'me301aa98093e',
      version: 4,
      from: 3,
      changed: ['body/bracket/face/1', 'body/bracket/face/2'],
      also: ['3 holes'],
      opNotMet: { op: 'hole', asked: { d: 6 }, measured: { d: 5 }, message: 'asked hole' },
    });
    expect(parseCadEditResult('{"ok":true,"message":"m1","version":2}')).toBeNull();
  });

  it('parses v-prefixed version labels and falls back', () => {
    expect(cadVersionNumber('v4')).toBe(4);
    expect(cadVersionNumber(7)).toBe(7);
    expect(cadVersionNumber('', 3)).toBe(3);
    expect(cadVersionNumber(null, 3)).toBe(3);
  });
});
