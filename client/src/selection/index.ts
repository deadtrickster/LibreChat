import { mermaidSelectable } from './adapters/mermaid';
import { imageSelectable } from './adapters/image';
import { proposalSelectableClient } from './adapters/proposal';
import { svgSelectable } from './adapters/svg';
import { drawioSelectable } from './adapters/drawio';
import { textSelectable } from './adapters/text';
import { cadSelectable } from './adapters/cad';
import { registerSelectable } from './registry';

registerSelectable(mermaidSelectable);
registerSelectable(proposalSelectableClient);
registerSelectable(imageSelectable);
registerSelectable(svgSelectable);
registerSelectable(drawioSelectable);
registerSelectable(textSelectable);
registerSelectable(cadSelectable);

export * from './contract';
export * from './registry';
export * from './describe';
export * from './store';
export { default as SelectionBar } from './SelectionBar';
export { default as SelectionAttached } from './SelectionAttached';
export { default as SentSelection } from './SentSelection';
export { default as SelectionMenu } from './SelectionMenu';
export { default as useReanchor } from './useReanchor';
export { useSelectableSurface } from './useSelectableSurface';
