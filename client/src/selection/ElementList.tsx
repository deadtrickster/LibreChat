import { memo } from 'react';
import type { ElementRef, SelectionElement } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';

/**
 * Every element of a piece of content as a checkbox list: the keyboard way to select, and the
 * only way for content that cannot be clicked (mermaid types selected by source line).
 */
function ElementList({
  elements,
  selected,
  onToggle,
  collapsed = false,
}: {
  elements: SelectionElement[];
  selected: Set<string>;
  onToggle: (ref: ElementRef) => void;
  /** Folded behind a summary: for content that is also selected by clicking. */
  collapsed?: boolean;
}) {
  const localize = useLocalize();
  if (elements.length === 0) {
    return null;
  }
  const list = (
    <fieldset
      className="border-border-light bg-surface-primary-alt max-h-60 overflow-y-auto border-t px-2 py-1"
      data-testid="selection-element-list"
    >
      <legend className="sr-only">{localize('com_ui_selection_elements')}</legend>
      {elements.map((element) => (
        <label
          key={element.ref.path}
          className="hover:bg-surface-hover flex min-h-10 cursor-pointer items-center gap-2 rounded px-2 text-sm"
        >
          <input
            type="checkbox"
            className="size-4 shrink-0"
            checked={selected.has(element.ref.path)}
            onChange={() => onToggle(element.ref)}
          />
          <span className="text-text-secondary shrink-0 font-mono text-xs">{element.kind}</span>
          <span className="min-w-0 truncate" title={element.label}>
            {element.label}
          </span>
        </label>
      ))}
    </fieldset>
  );
  if (!collapsed) {
    return list;
  }
  return (
    <details className="border-border-light border-t" data-testid="selection-element-details">
      <summary className="text-text-secondary flex min-h-10 cursor-pointer items-center px-4 text-xs">
        {localize('com_ui_selection_elements_count', { 0: elements.length })}
      </summary>
      {list}
    </details>
  );
}

export default memo(ElementList);
