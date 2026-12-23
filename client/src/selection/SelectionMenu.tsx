import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useLocalize } from '~/hooks';
import type { SurfaceMenu } from './useSelectableSurface';

const WIDTH = 224;
const HEIGHT = 96;

/** The right-click and long-press menu: add the selection to the prompt, or clear it. */
export default function SelectionMenu({
  menu,
  onAdd,
  onClear,
  onClose,
}: {
  menu: SurfaceMenu | null;
  onAdd: () => void;
  onClear: () => void;
  onClose: () => void;
}) {
  const localize = useLocalize();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) {
      return;
    }
    ref.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const away = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) {
        onClose();
      }
    };
    document.addEventListener('pointerdown', away, true);
    return () => document.removeEventListener('pointerdown', away, true);
  }, [menu, onClose]);

  if (!menu) {
    return null;
  }
  const left = Math.max(8, Math.min(menu.x, window.innerWidth - WIDTH - 8));
  const top = Math.max(8, Math.min(menu.y, window.innerHeight - HEIGHT - 8));
  const onKeyDown = (event: React.KeyboardEvent) => {
    const items = Array.from(
      ref.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [],
    );
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      items[(at + step + items.length) % items.length]?.focus();
    }
  };
  const item =
    'hover:bg-surface-hover focus-visible:bg-surface-hover flex min-h-10 w-full items-center rounded-md px-3 text-start text-sm outline-none';
  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label={localize('com_ui_selection')}
      data-testid="selection-menu"
      className="border-border-medium bg-surface-primary text-text-primary fixed z-[1000] rounded-lg border p-1 shadow-lg"
      style={{ left, top, width: WIDTH }}
      onKeyDown={onKeyDown}
    >
      <button type="button" role="menuitem" className={item} onClick={onAdd}>
        {localize('com_ui_selection_add_to_prompt')}
      </button>
      <button type="button" role="menuitem" className={item} onClick={onClear}>
        {localize('com_ui_selection_clear')}
      </button>
    </div>,
    document.body,
  );
}
