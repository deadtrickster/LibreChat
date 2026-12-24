/**
 * CAD's server half. The doc is a cad-mcp version: its topology is fetched from cad-mcp's own
 * route, `describe` comes from the `cad_topology` tool, and an edit is `cad_edit` with the
 * selected paths as targets and the op as its intent, returning cad-mcp's `selection_after`.
 */
const {
  CAD_OPS,
  cadDescribe,
  cadEntities,
  cadLabel,
  cadKind,
  cadNoun,
  cadRef,
  parseCadPath,
} = require('librechat-data-provider');
const CadMcp = require('../CadMcp');

const topologyOf = (bytes) => JSON.parse(Buffer.from(bytes).toString('utf8'));

/** Reads the version's topology once per doc: the re-anchor needs it for the new labels. */
async function topologyFor(doc, version) {
  const n = CadMcp.versionNumber(version ?? doc.version);
  if (doc._topologies && doc._topologies[n]) {
    return doc._topologies[n];
  }
  const topology = topologyOf(await CadMcp.fetchTopologyBytes(doc.modelId, n));
  doc._topologies = { ...(doc._topologies ?? {}), [n]: topology };
  return topology;
}

const entriesOf = (topology) => new Map(cadEntities(topology).map((one) => [one.path, one]));

function labelOfPath(topology, path) {
  const entity = entriesOf(topology).get(path);
  return entity ? cadLabel(entity, topology) : path;
}

function kindOfPath(topology, path) {
  const entity = entriesOf(topology).get(path);
  return entity ? cadKind(entity) : 'node';
}

function nounOfPath(topology, path) {
  const entity = entriesOf(topology).get(path);
  return entity ? cadNoun(entity) : (parseCadPath(path)?.kind ?? 'body');
}

/** The block lines `cad_topology` adds on detail = source: PARAMS candidates and the hint. */
function sourceExtras(described) {
  const params = Array.isArray(described?.params)
    ? described.params.map((param) => ({
        name: String(param?.name ?? ''),
        value: Number(param?.value ?? 0),
        dimension: param?.dimension,
        drives: Array.isArray(param?.drives) ? param.drives : [],
      }))
    : [];
  return { params, selectorHint: described?.selector_hint ?? null };
}

function registerCadServerType(registerServerType) {
  registerServerType('cad', {
    ops: CAD_OPS,

    /** `load(message, container, local, version)`: no message; the version is the ref's. */
    async load(_message, container, _local, version) {
      const modelId = CadMcp.assertModelId(container?.cad);
      const n = version ? CadMcp.versionNumber(version) : null;
      const resolved = n ?? CadMcp.versionNumber((await CadMcp.cadHistory(modelId)).latest ?? null);
      const topology = topologyOf(await CadMcp.fetchTopologyBytes(modelId, resolved));
      return {
        type: 'cad',
        container,
        modelId,
        version: resolved,
        topology,
        _topologies: { [resolved]: topology },
      };
    },

    heading(doc) {
      const keys = (doc.topology.bodies ?? []).map((body) => body.key).filter(Boolean);
      const name = keys[0] ?? doc.modelId;
      const engine = doc.topology.engine || 'cad';
      return { name, title: `cad "${name}" (${engine})` };
    },

    /** `cad_topology` with detail = source: the label, the params that drive it, the hint. */
    async describe(doc, entry) {
      const payload = await CadMcp.cadTopology({
        model_id: doc.modelId,
        version: `v${doc.version}`,
        ids: [entry.ref.path],
        detail: 'source',
      });
      if (payload?.ok === false) {
        return null;
      }
      if (Array.isArray(payload?.missing) && payload.missing.length > 0) {
        return null;
      }
      const described = payload?.describe?.[0] ?? payload?.elements?.[0];
      if (!described) {
        return null;
      }
      const element = cadDescribe(
        doc.topology,
        { ...entry.ref, version: doc.version },
        'source',
        sourceExtras(described),
      );
      return {
        kind: described.kind ?? element.kind,
        noun: described.noun ?? element.noun,
        label: described.label ?? element.label,
        ...(element.excerpt ? { excerpt: element.excerpt } : {}),
      };
    },

    /**
     * One edit is one cad_edit: the source change the model wrote, the selected paths as its
     * targets and the op as its intent. cad-mcp measures the op's postcondition and re-anchors.
     */
    async apply(doc, edits, selected) {
      if (edits.length !== 1) {
        throw new Error('cad takes one edit per selection_edit call');
      }
      const edit = edits[0];
      if (!edit.change || typeof edit.change !== 'object') {
        throw new Error(
          'cad needs change: the cad_edit change ({"kind":"patch","unified_diff":"..."}, ' +
            '{"kind":"replace","source":"..."} or {"kind":"params","values":{...}})',
        );
      }
      const result = await CadMcp.cadEdit({
        model_id: doc.modelId,
        change: edit.change,
        base_version: `v${doc.version}`,
        targets: selected,
        intent: { op: edit.op, args: edit.args ?? {} },
      });
      if (result?.ok === false || !result?.version) {
        const message = result?.message || result?.error || 'cad_edit answered no version';
        throw new Error(message);
      }
      const version = CadMcp.versionNumber(result.version);
      const changed = Array.isArray(result.changed) ? result.changed : [];
      return {
        text: result.source ?? '',
        version,
        changed: changed.map((one) => one.path).filter(Boolean),
        also: changed.map((one) => ({ path: one.path, label: one.label ?? one.path })),
        selectionAfter: Array.isArray(result.selection_after) ? result.selection_after : [],
        opNotMet: result.op_not_met ?? null,
        warnings: result.warnings ?? [],
      };
    },

    /**
     * What became of each selected element after the edit: cad-mcp's selection_after, with the
     * new version's own label for whatever it maps to. `split` and `replaced` keep their parts.
     */
    async reanchorEntry(entry, newDoc) {
      const after = (newDoc.result?.selectionAfter ?? []).find(
        (one) => one.path === entry.ref.path,
      );
      if (!after || after.fate === 'stale') {
        return {
          ...entry,
          stale: true,
          ref: { ...entry.ref, version: newDoc.version },
          fate: {
            fate: 'stale',
            parts: [],
            note: after?.note
              ? `${after.note} in v${newDoc.version}`
              : `gone in v${newDoc.version}`,
          },
        };
      }
      const topology = await topologyFor(newDoc, newDoc.version);
      const version = newDoc.version;
      const refAt = (path) => ({ ...entry.ref, version, path });
      if (after.fate === 'split' || after.fate === 'replaced') {
        const parts = (after.parts ?? []).map((part) => refAt(part.path ?? part));
        const first = parts[0] ?? refAt(entry.ref.path);
        return {
          ...entry,
          ref: first,
          label: labelOfPath(topology, first.path),
          stale: after.fate === 'replaced',
          fate: {
            fate: after.fate,
            parts,
            note: after.note ?? (after.fate === 'split' ? `split in ${parts.length}` : 'replaced'),
          },
        };
      }
      const target = after.new_ref?.path ?? entry.ref.path;
      return {
        ...entry,
        ref: refAt(target),
        label: labelOfPath(topology, target),
        ...(after.fate === 'moved'
          ? {
              fate: {
                fate: 'moved',
                note: after.distance_mm != null ? `moved ${after.distance_mm} mm` : 'moved',
              },
            }
          : { fate: { fate: 'preserved' } }),
      };
    },

    /** The block's word for a noun, and a card that reloads on its own: the version is the doc's. */
    noun: nounOfPath,
    kind: kindOfPath,
    refAt: (doc, path) => cadRef(doc.modelId, doc.version, path),
  });
}

module.exports = { registerCadServerType };
