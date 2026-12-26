import { useCallback, useRef } from 'react';
import { useToastContext, disabledFillClasses } from '@librechat/client';
import type { CSSProperties, KeyboardEvent } from 'react';
import { LETICHAT_THEMES, isThemeId, resolveLetichatTheme, themeById } from './registry';
import type { LetichatTheme, LetichatThemeChoice } from './registry';
import { useSaveThemeMutation, useThemeQuery } from './api';
import { dataUri } from './motifs';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

type Option = { choice: LetichatThemeChoice; label: string; look: LetichatTheme };

function Swatch({ look }: { look: LetichatTheme }) {
  const [page, accent, mark] = look.swatch;
  const motif = look.motifs[0];
  /* A preview of another look, so its colours come from the look, not from the tokens. */
  const colours = { '--look-page': page, '--look-accent': accent, '--look-mark': mark };
  return (
    <span
      aria-hidden="true"
      style={colours as CSSProperties}
      className="border-border-medium relative flex h-9 w-14 shrink-0 items-end gap-1 overflow-hidden rounded-lg border bg-(--look-page) p-1"
    >
      <span className="h-3 w-3 rounded-full bg-(--look-accent)" />
      <span className="h-3 w-3 rounded-full bg-(--look-mark)" />
      {motif && (
        <img
          src={dataUri(motif)}
          alt=""
          draggable={false}
          className="absolute end-0.5 top-0.5 h-6 w-auto max-w-[1.75rem]"
        />
      )}
    </span>
  );
}

/**
 * Settings > General: the user's look, stored on their account so every device shows it.
 * Automatic follows the default for their role (the kid look for kids, stock for adults).
 */
export default function ThemePicker() {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const { data } = useThemeQuery(true);
  const save = useSaveThemeMutation();
  const group = useRef<HTMLDivElement>(null);

  const roleLook = resolveLetichatTheme(undefined, data?.roleDefault);
  const options: Option[] = [
    {
      choice: 'auto',
      label: localize('com_nav_letichat_look_auto', { look: roleLook.label }),
      look: roleLook,
    },
    ...LETICHAT_THEMES.map((look) => ({ choice: look.id, label: look.label, look })),
  ];
  const selected: LetichatThemeChoice =
    data?.choice && (data.choice === 'auto' || isThemeId(data.choice)) ? data.choice : 'auto';

  const pick = useCallback(
    (choice: LetichatThemeChoice) => {
      if (choice === selected) {
        return;
      }
      save.mutate(choice, {
        onError: () =>
          showToast({ message: localize('com_ui_error_updating_preferences'), status: 'error' }),
      });
    },
    [localize, save, selected, showToast],
  );

  /** Arrow keys move the choice, as in any radio group. */
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) {
      return;
    }
    event.preventDefault();
    const index = options.findIndex((option) => option.choice === selected);
    const next = options[(index + step + options.length) % options.length];
    pick(next.choice);
    group.current?.querySelector<HTMLButtonElement>(`[data-choice="${next.choice}"]`)?.focus();
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="min-w-0">
        <div id="letichat-look-label" className="text-text-primary text-sm">
          {localize('com_nav_letichat_look')}
        </div>
        <p id="letichat-look-description" className="text-text-secondary mt-1 text-xs">
          {localize('com_nav_letichat_look_description')}
        </p>
      </div>
      <div
        ref={group}
        role="radiogroup"
        aria-labelledby="letichat-look-label"
        aria-describedby="letichat-look-description"
        data-testid="letichat-look-picker"
        onKeyDown={onKeyDown}
        className="grid grid-cols-1 gap-2 min-[360px]:grid-cols-2 sm:grid-cols-3"
      >
        {options.map(({ choice, label, look }) => {
          const checked = choice === selected;
          return (
            <button
              key={choice}
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={checked ? 0 : -1}
              data-choice={choice}
              data-testid={`letichat-look-${choice}`}
              disabled={!data}
              onClick={() => pick(choice)}
              className={cn(
                'flex min-h-12 min-w-0 items-center gap-2 rounded-xl border p-2 text-start text-sm transition-colors',
                'focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50',
                disabledFillClasses,
                checked
                  ? 'border-border-xheavy bg-surface-active text-text-primary font-semibold'
                  : 'border-border-light text-text-secondary hover:bg-surface-hover',
              )}
            >
              <Swatch look={choice === 'auto' ? themeById(look.id) : look} />
              <span className="min-w-0 break-words">{label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
