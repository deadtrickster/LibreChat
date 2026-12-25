import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocalize } from '~/hooks';
import { pickerEmoji, recentEmoji } from './emoji';

/**
 * A searchable grid of the rooms' emoji above the composer, the recent ones first. The room's own
 * map, so no picker library ships for it. Escape closes it and gives the draft its focus back.
 */
export default function EmojiPicker({
  room,
  onPick,
  onClose,
}: {
  room: string;
  onPick: (emoji: string) => void;
  onClose: () => void;
}) {
  const localize = useLocalize();
  const [query, setQuery] = useState('');
  const recent = useMemo(() => recentEmoji(), []);
  const list = useMemo(() => pickerEmoji(query, recent), [query, recent]);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    search.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div
      id={`letibot-room-emoji-picker-${room}`}
      data-testid="letibot-room-emoji-picker"
      role="dialog"
      aria-label={localize('com_ui_letibot_rooms_emoji')}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
      className="border-border-light bg-surface-primary space-y-1.5 rounded-lg border p-1.5 shadow-sm"
    >
      <input
        ref={search}
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && list.length > 0) {
            event.preventDefault();
            onPick(list[0].emoji);
          }
        }}
        placeholder={localize('com_ui_letibot_rooms_emoji_search')}
        aria-label={localize('com_ui_letibot_rooms_emoji_search')}
        data-testid="letibot-room-emoji-search"
        className="border-border-medium bg-surface-primary text-text-primary placeholder:text-text-secondary block min-h-10 w-full rounded-md border px-2 text-sm outline-none"
      />
      <div
        role="listbox"
        aria-label={localize('com_ui_letibot_rooms_emoji')}
        className="grid max-h-40 grid-cols-[repeat(auto-fill,minmax(2.5rem,1fr))] overflow-y-auto"
      >
        {list.map((item) => (
          <button
            key={item.code}
            type="button"
            role="option"
            aria-selected={false}
            title={`:${item.code}:`}
            aria-label={`:${item.code}:`}
            data-testid="letibot-room-emoji-pick"
            data-code={item.code}
            onClick={() => onPick(item.emoji)}
            className="hover:bg-surface-hover focus-visible:ring-text-primary inline-flex size-10 items-center justify-center rounded-md text-xl leading-none outline-hidden focus-visible:ring-2"
          >
            {item.emoji}
          </button>
        ))}
        {list.length === 0 && (
          <p className="text-text-secondary col-span-full p-2 text-xs">
            {localize('com_ui_letibot_rooms_emoji_none')}
          </p>
        )}
      </div>
    </div>
  );
}
