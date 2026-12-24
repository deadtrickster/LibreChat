/**
 * The two selection tools a native agent gets once the conversation has a selection store:
 * `get_selection` reads the turn's snapshot, `selection_edit` edits the selected content in
 * place. They stay registered after the selection is cleared, so the tool list is stable.
 */
const { z } = require('zod');
const { tool } = require('@librechat/agents/langchain/tools');
const {
  GET_SELECTION_TOOL,
  SELECTION_EDIT_TOOL,
  selectionEditSchema,
} = require('librechat-data-provider');
const { describeSnapshot, snapshotBlock } = require('./content');
const { applySelectionEdit } = require('./edit');

const GET_DESCRIPTION =
  'Read what the person has selected in this chat (diagram nodes, edges or lines, proposal text, picture regions): ' +
  'each element with its path and label, the source lines behind it, and a `target` per piece of ' +
  'content for selection_edit. Call it when the request refers to "this", "it", "these" or ' +
  'otherwise points at something without naming it, and a selection hint is present.';

const EDIT_DESCRIPTION = [
  'Edit the selected content in place, as a new version of the same diagram or proposal.',
  'Pass target and base_version from get_selection (the `target:` line and the `v<n>` of its heading), and edits:',
  '- {"op":"restyle","path":"node/B","style":{"fill":"#f66","font-weight":"bold"}} (flowchart nodes and edges; keys fill, color, stroke, stroke-width, stroke-dasharray, font-weight, font-size, font-style)',
  '- {"op":"relabel","path":"node/B","text":"New label"} (flowchart nodes and edges, sequence messages)',
  '- {"op":"replace","path":"line/4" or "edge/i0","text":"one or more mermaid lines"} (replaces that line; proposals: path "p1/span/all")',
  '- {"op":"replace","path":"region/<sha>","text":"what to put there"} (a picture region: the image editor repaints only that region, as the picture\'s next version)',
  '- {"op":"add","text":"mermaid lines"}, {"op":"remove","path":"node/B"}, {"op":"connect","from":"node/A","to":"node/B","label":"yes"}',
  'Change only the selected elements unless asked otherwise; anything else you change is shown to the person with Undo.',
  'A CAD selection (type cad, paths body/<key>/face|edge|vertex/<i>) takes one edit: {"op":"resize"|"hole"|"fillet"|"chamfer"|"extrude"|"move"|"remove", "args":{...}, "change":{...}} where change is the cad_edit change ({"kind":"patch","unified_diff":"..."}, {"kind":"replace","source":"..."} or {"kind":"params","values":{...}}) and args the op\'s own ({r:2}, {d:6}, {param,value}, {axis,factor}, {distance}, {vector}). The server calls cad_edit with the selected paths as targets and returns selection_after fates.',
  'An op the content does not support is refused.',
  'Set propose: true to offer a picture edit for the person to accept, reject or edit, instead of applying it; when they asked to be asked first, every picture edit is offered so.',
].join('\n');

const editSchema = z.object({
  target: z.string().optional().describe('The target line from get_selection.'),
  base_version: z.number().int().describe('The version the edit applies to.'),
  propose: z
    .boolean()
    .optional()
    .describe('Offer the edit as a proposal the person accepts, instead of applying it.'),
  edits: z
    .array(
      z
        .object({
          op: z.string(),
          path: z.string().optional(),
          text: z.string().optional(),
          style: z.record(z.string(), z.string()).optional(),
          from: z.string().optional(),
          to: z.string().optional(),
          label: z.string().optional(),
          change: z
            .record(z.string(), z.unknown())
            .optional()
            .describe('CAD: the cad_edit change (patch, replace or params).'),
          args: z
            .record(z.string(), z.unknown())
            .optional()
            .describe('CAD: the op arguments ({r: 2}, {d: 6}, {param, value}, ...).'),
        })
        .describe('One op on one element path.'),
    )
    .min(1),
});

/** The tools for one turn, or none when the conversation never had a selection. */
function createSelectionTools(req) {
  const turn = req?.selectionTurn;
  if (!turn) {
    return [];
  }
  const getSelection = tool(
    async () => {
      const groups = await describeSnapshot(turn.userId, turn.conversationId, turn.entries);
      const block = snapshotBlock(groups);
      return block || 'Nothing is selected. Ask the person which part they mean.';
    },
    {
      name: GET_SELECTION_TOOL,
      description: GET_DESCRIPTION,
      schema: z.object({}).strict(),
    },
  );
  const selectionEdit = tool(
    async (input) => {
      try {
        const parsed = selectionEditSchema.safeParse(input);
        const result = await applySelectionEdit(turn, parsed.success ? parsed.data : input);
        return JSON.stringify(result);
      } catch (error) {
        return JSON.stringify({ ok: false, error: error.message });
      }
    },
    {
      name: SELECTION_EDIT_TOOL,
      description: EDIT_DESCRIPTION,
      schema: editSchema,
    },
  );
  return [getSelection, selectionEdit];
}

module.exports = { createSelectionTools };
