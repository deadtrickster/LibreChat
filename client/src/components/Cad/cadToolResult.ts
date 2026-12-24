/**
 * Which tool results carry a cad-mcp model, and where the model and version are written in
 * them. A render tool writes `model_id: m…` and `version: v1`; `cad_edit` and friends answer JSON
 * with the same two fields.
 */
import { cadVersionNumber } from 'librechat-data-provider';

/** The tools a first-party CAD card stands for: a rendered model, not an edit or a query. */
export const CAD_RENDER_TOOLS = [
  'cad_openscad',
  'cad_cadquery',
  'cad_build123d',
  'cad_freecad',
] as const;

export interface CadResultLocation {
  modelId: string;
  version: number;
}

const MODEL_ID = /\bmodel_id:\s*([A-Za-z0-9_-]+)/;
const VERSION = /\bversion:\s*v?(\d+)/i;
const MODEL_ID_SHAPE = /^m[0-9a-z]+$/i;

/** The tool's own name without the `_mcp_<server>` suffix LibreChat appends. */
export function toolNameBase(name: string | undefined | null): string {
  const text = String(name ?? '');
  const at = text.indexOf('_mcp_');
  return at >= 0 ? text.slice(0, at) : text;
}

/** `{modelId, version}` from a cad-mcp tool result, or null when the result carries none. */
export function parseCadToolResult(output: string | null | undefined): CadResultLocation | null {
  if (typeof output !== 'string' || output.trim() === '') {
    return null;
  }
  const trimmed = output.trim();
  if (trimmed.startsWith('{')) {
    try {
      const payload = JSON.parse(trimmed) as Record<string, unknown>;
      const modelId = typeof payload.model_id === 'string' ? payload.model_id : null;
      if (modelId && MODEL_ID_SHAPE.test(modelId)) {
        const version = cadVersionNumber(payload.version ?? payload.latest, 0);
        if (version > 0) {
          return { modelId, version };
        }
      }
    } catch {
      /* not JSON: fall through to the render result's lines */
    }
  }
  const model = MODEL_ID.exec(trimmed);
  if (!model || !MODEL_ID_SHAPE.test(model[1])) {
    return null;
  }
  const version = VERSION.exec(trimmed);
  return { modelId: model[1], version: version ? cadVersionNumber(version[1]) : 1 };
}

/** The location a render tool call names, or null when the call is not a cad render. */
export function cadRenderLocation(
  name: string | undefined | null,
  output: string | null | undefined,
): CadResultLocation | null {
  const base = toolNameBase(name);
  if (!(CAD_RENDER_TOOLS as readonly string[]).includes(base)) {
    return null;
  }
  return parseCadToolResult(output);
}
