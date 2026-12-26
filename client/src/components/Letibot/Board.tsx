import { useState } from 'react';
import { Check, Loader2, Plus } from 'lucide-react';
import { disabledInkClasses } from '@librechat/client';
import { LETIBOT_TODO_STATUSES } from 'librechat-data-provider';
import type { LetibotTodo, LetibotTodoStatus } from 'librechat-data-provider';
import {
  todoIsWritable,
  todoRefusal,
  useAddLetibotTodoMutation,
  useLetibotTodosQuery,
  useMoveLetibotTodoMutation,
} from '~/data-provider/Letibot/todos';
import type { LetibotTodoRefusal } from '~/data-provider/Letibot/todos';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks';
import { cn } from '~/utils';

/** The five words the daemon uses, in the words a person reads. */
export const TODO_LABEL: Record<LetibotTodoStatus, TranslationKeys> = {
  pending: 'com_ui_letibot_todo_pending',
  in_progress: 'com_ui_letibot_todo_in_progress',
  completed: 'com_ui_letibot_todo_completed',
  postponed: 'com_ui_letibot_todo_postponed',
  cancelled: 'com_ui_letibot_todo_cancelled',
};

/** A status this reader does not know reads as itself rather than as nothing. */
export function todoStatusLabel(
  localize: (key: TranslationKeys) => string,
  status: string,
): string {
  const known = (LETIBOT_TODO_STATUSES as readonly string[]).includes(status)
    ? (status as LetibotTodoStatus)
    : null;
  return known ? localize(TODO_LABEL[known]) : status;
}

/** A tick marks a row done; a tick on a done row puts it back to pending. */
const done = (todo: LetibotTodo): boolean =>
  todo.status === 'completed' || todo.status === 'cancelled';

/** The refusal the board answers by name; every other one gets the plain sentence. */
const WRITE_FAILURE: Record<string, TranslationKeys> = {
  not_yours: 'com_ui_letibot_todo_not_yours',
  no_row: 'com_ui_letibot_todo_no_row',
  already_there: 'com_ui_letibot_todo_already_there',
  no_content: 'com_ui_letibot_todo_no_content',
  bad_status: 'com_ui_letibot_todo_bad_status',
  not_owner: 'com_ui_letibot_todo_not_owner',
};

/** The row's author in words: the operator wrote it from this chat, the model from its turn, a
 *  seat by its own name. */
function byWho(localize: (key: TranslationKeys) => string, by: string): string {
  if (by === 'operator') {
    return localize('com_ui_letibot_todo_by_you');
  }
  if (by === 'model') {
    return localize('com_ui_letibot_todo_by_model');
  }
  return by;
}

/** The tick's box: filled when the row is done, outlined when it is open, faint when read-only. */
const TICK: Record<'done' | 'open' | 'locked', string> = {
  done: 'bg-status-success border-transparent text-white',
  open: 'border-border-xheavy',
  locked: 'border-border-light',
};

function tickKind(finished: boolean, writable: boolean): keyof typeof TICK {
  if (finished) {
    return 'done';
  }
  return writable ? 'open' : 'locked';
}

export function BoardRow({
  todo,
  busy,
  onToggle,
}: {
  todo: LetibotTodo;
  busy: boolean;
  onToggle: (todo: LetibotTodo) => void;
}) {
  const localize = useLocalize();
  const writable = todoIsWritable(todo);
  const finished = done(todo);
  const tick = tickKind(finished, writable);
  return (
    <li
      data-testid="letibot-todo-row"
      data-status={todo.status}
      data-by={todo.by}
      data-writable={writable}
      className="hover:bg-surface-hover flex items-start gap-2 rounded-lg px-2 py-1.5"
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={finished}
        aria-label={todo.content}
        data-testid="letibot-todo-check"
        disabled={!writable || busy}
        onClick={() => onToggle(todo)}
        className={cn(
          'mt-0.5 inline-flex size-10 shrink-0 items-center justify-center rounded-full outline-hidden md:size-6',
          writable
            ? 'focus-visible:ring-text-primary hover:bg-surface-active-alt focus-visible:ring-2'
            : 'cursor-default',
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'flex size-5 items-center justify-center rounded-full border md:size-4',
            TICK[tick],
          )}
        >
          {finished && <Check className="size-3.5" strokeWidth={3} />}
        </span>
      </button>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className={cn(
            'text-text-primary min-w-0 text-sm break-words',
            finished && 'text-text-secondary line-through',
          )}
          dir="auto"
        >
          {todo.content}
        </span>
        <span className="text-text-tertiary flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
          <span data-testid="letibot-todo-status">{todoStatusLabel(localize, todo.status)}</span>
          <span data-testid="letibot-todo-by">{byWho(localize, todo.by)}</span>
          {todo.needs.length > 0 && (
            <span data-testid="letibot-todo-needs" className="text-status-warning min-w-0">
              {localize('com_ui_letibot_todo_waiting_on', {
                rows: todo.needs.map((need) => need.content).join(', '),
              })}
            </span>
          )}
        </span>
      </span>
    </li>
  );
}

/** The form that adds a row to the operator's half of the board: Enter adds, Escape clears. */
export function AddTodoRow({ onAdd, busy }: { onAdd: (content: string) => void; busy: boolean }) {
  const localize = useLocalize();
  const [value, setValue] = useState('');
  const submit = () => {
    const text = value.trim();
    if (text === '' || busy) {
      return;
    }
    onAdd(text);
    setValue('');
  };
  return (
    <form
      data-testid="letibot-todo-add"
      className="border-border-light flex shrink-0 items-center gap-2 border-t px-2 py-2"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      onReset={() => setValue('')}
    >
      <Plus className="text-text-secondary size-4 shrink-0" aria-hidden="true" />
      <input
        type="text"
        value={value}
        maxLength={200}
        aria-label={localize('com_ui_letibot_todo_add_row')}
        placeholder={localize('com_ui_letibot_todo_placeholder')}
        onChange={(event) => setValue(event.target.value)}
        className="text-text-primary placeholder:text-text-tertiary focus-visible:ring-text-primary h-10 min-w-0 flex-1 rounded-lg bg-transparent px-2 text-sm outline-hidden focus-visible:ring-2 md:h-8"
      />
      <button
        type="submit"
        data-testid="letibot-todo-add-submit"
        disabled={value.trim() === '' || busy}
        aria-label={localize('com_ui_letibot_todo_add_row')}
        className={cn(
          'text-text-primary hover:bg-surface-hover focus-visible:ring-text-primary inline-flex size-10 shrink-0 items-center justify-center rounded-full outline-hidden focus-visible:ring-2 md:size-8',
          disabledInkClasses,
        )}
      >
        {busy ? (
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        ) : (
          <Check className="size-4" aria-hidden="true" />
        )}
      </button>
    </form>
  );
}

/**
 * The session's board, as the drawer's second tab: every row with a status checkbox. An operator's
 * row is editable (tick, and a new row from the form below); a model's row is read-only, with the
 * rows it waits on shown. A write is drawn at once and rolled back if head-api refuses it.
 */
export default function BoardTab({
  endpoint,
  model,
  enabled,
}: {
  endpoint: string;
  model: string;
  enabled: boolean;
}) {
  const localize = useLocalize();
  const query = useLetibotTodosQuery(endpoint, model, enabled);
  const add = useAddLetibotTodoMutation(endpoint, model);
  const move = useMoveLetibotTodoMutation(endpoint, model);
  const todos = query.data?.todos ?? [];
  const readRefusal = query.isError ? todoRefusal(query.error) : null;
  const writeRefusal: LetibotTodoRefusal | null =
    (move.isError ? todoRefusal(move.error) : null) ??
    (add.isError ? todoRefusal(add.error) : null);
  const busy = add.isLoading || move.isLoading;

  const toggle = (todo: LetibotTodo) => {
    if (!todoIsWritable(todo) || busy) {
      return;
    }
    move.mutate({
      content: todo.content,
      status: done(todo) ? 'pending' : 'completed',
    });
  };

  let emptyKey: TranslationKeys | null = null;
  if (readRefusal?.code === 'not_owner') {
    emptyKey = 'com_ui_letibot_todo_not_owner';
  } else if (readRefusal) {
    emptyKey = 'com_ui_letibot_board_failed';
  } else if (query.isSuccess && todos.length === 0) {
    emptyKey = 'com_ui_letibot_board_empty';
  }

  return (
    <div data-testid="letibot-board-tab" className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-1 py-1">
        {query.isLoading && (
          <ul aria-hidden="true" className="px-1">
            {[0, 1, 2].map((index) => (
              <li key={index} className="flex items-center gap-2 px-2 py-2">
                <span className="border-border-light size-5 rounded-full border" />
                <span className="bg-surface-tertiary h-3 w-2/3 rounded" />
              </li>
            ))}
          </ul>
        )}
        {emptyKey && (
          <p
            role="status"
            data-testid="letibot-todos-empty"
            data-code={readRefusal?.code}
            className="text-text-secondary px-3 py-6 text-sm"
          >
            {localize(emptyKey)}
          </p>
        )}
        {todos.length > 0 && (
          <ul>
            {todos.map((todo) => (
              <BoardRow key={todo.content} todo={todo} busy={busy} onToggle={toggle} />
            ))}
          </ul>
        )}
      </div>
      {writeRefusal && (
        <p
          role="status"
          data-testid="letibot-todo-error"
          data-code={writeRefusal.code}
          className="text-status-error shrink-0 px-3 py-1.5 text-xs"
        >
          {localize(WRITE_FAILURE[writeRefusal.code] ?? 'com_ui_letibot_todo_write_failed')}
        </p>
      )}
      <AddTodoRow busy={busy} onAdd={(content) => add.mutate({ content })} />
    </div>
  );
}
