import { useId, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { cn, disabledFillClasses } from '@librechat/client';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks';
import { letibotErrorCode } from '~/data-provider/Letibot/sessions';
import { useStartLetibotSessionMutation } from '~/data-provider/Letibot/projects';
import type { LetibotProject } from '~/data-provider/Letibot/projects';
import useOpenLetibotSession from '~/hooks/Letibot/useOpenLetibotSession';
import { autoBox, projectBoxes, startFolder } from './model';

const START_FAILURE: Record<string, TranslationKeys> = {
  unknown_folder: 'com_ui_letibot_projects_start_unknown_folder',
  unknown_host: 'com_ui_letibot_projects_start_unknown_host',
  not_owner: 'com_ui_letibot_sessions_not_owner',
};

const FIELD =
  'border-border-light bg-surface-primary text-text-primary focus-visible:ring-text-primary min-h-10 w-full min-w-0 rounded-md border px-2 py-1.5 text-sm outline-hidden focus-visible:ring-2';
const LABEL = 'text-text-secondary block text-xs font-medium';

/**
 * A new letibot session in the project's folder. The box is the project's preferred one unless
 * another of its boxes is chosen; a box without a folder of the project is never offered.
 */
export default function NewSession({
  endpoint,
  project,
  onDone,
}: {
  endpoint: string;
  project: LetibotProject;
  onDone: () => void;
}) {
  const localize = useLocalize();
  const id = useId();
  const boxes = projectBoxes(project);
  const [box, setBox] = useState(autoBox(project));
  const [model, setModel] = useState(project.model);
  const [mode, setMode] = useState(project.mode);
  const [prompt, setPrompt] = useState('');
  const [failure, setFailure] = useState<{ code: string; message: string } | null>(null);
  const start = useStartLetibotSessionMutation(endpoint, project.name);
  const openSession = useOpenLetibotSession(endpoint);

  const folder = startFolder(project, box);
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (folder === '' || start.isLoading) {
      return;
    }
    setFailure(null);
    start.mutate(
      { folder, host: box, model, mode, prompt },
      {
        onSuccess: (session) => {
          onDone();
          void openSession(session);
        },
        onError: (error) => {
          const body = (error as { response?: { data?: { error?: { message?: string } } } })
            ?.response?.data?.error;
          setFailure({ code: letibotErrorCode(error), message: body?.message ?? '' });
        },
      },
    );
  };

  return (
    <form
      data-testid="letibot-project-new-session"
      onSubmit={submit}
      className="border-border-light mx-2 mb-2 space-y-2 rounded-lg border p-2"
    >
      <div>
        <label htmlFor={`${id}-box`} className={LABEL}>
          {localize('com_ui_letibot_projects_box')}
        </label>
        <select
          id={`${id}-box`}
          data-testid="letibot-project-new-box"
          value={box}
          onChange={(event) => setBox(event.target.value)}
          className={FIELD}
        >
          {boxes.map((name, index) => (
            <option key={name} value={name}>
              {index === 0 && project.lake === true
                ? localize('com_ui_letibot_projects_box_auto', { box: name })
                : name}
            </option>
          ))}
        </select>
        <p
          data-testid="letibot-project-new-folder"
          className="text-text-secondary mt-0.5 truncate text-xs"
          title={folder}
        >
          {folder}
        </p>
      </div>
      <p data-testid="letibot-project-new-engine" className="text-text-secondary text-xs">
        {localize('com_ui_letibot_projects_engine', { engine: 'letibot' })}
      </p>
      <div className="grid grid-cols-2 gap-2">
        <div className="min-w-0">
          <label htmlFor={`${id}-model`} className={LABEL}>
            {localize('com_ui_model')}
          </label>
          <input
            id={`${id}-model`}
            data-testid="letibot-project-new-model"
            value={model}
            onChange={(event) => setModel(event.target.value)}
            className={FIELD}
          />
        </div>
        <div className="min-w-0">
          <label htmlFor={`${id}-mode`} className={LABEL}>
            {localize('com_ui_letibot_projects_mode')}
          </label>
          <input
            id={`${id}-mode`}
            data-testid="letibot-project-new-mode"
            value={mode}
            onChange={(event) => setMode(event.target.value)}
            className={FIELD}
          />
        </div>
      </div>
      <div>
        <label htmlFor={`${id}-prompt`} className={LABEL}>
          {localize('com_ui_letibot_projects_prompt')}
        </label>
        <textarea
          id={`${id}-prompt`}
          data-testid="letibot-project-new-prompt"
          rows={2}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          className={`${FIELD} resize-y`}
        />
      </div>
      {failure != null && (
        <p
          data-testid="letibot-project-new-error"
          role="status"
          className="text-status-error text-xs break-words"
        >
          {START_FAILURE[failure.code] != null
            ? localize(START_FAILURE[failure.code])
            : failure.message || localize('com_ui_letibot_projects_start_failed')}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button
          type="button"
          data-testid="letibot-project-new-cancel"
          onClick={onDone}
          className="text-text-secondary hover:bg-surface-hover focus-visible:ring-text-primary inline-flex min-h-10 items-center rounded-md px-3 text-sm outline-hidden focus-visible:ring-2"
        >
          {localize('com_ui_cancel')}
        </button>
        <button
          type="submit"
          data-testid="letibot-project-new-start"
          disabled={folder === '' || start.isLoading}
          className={cn(
            'bg-surface-submit hover:bg-surface-submit-hover focus-visible:ring-text-primary inline-flex min-h-10 items-center gap-1 rounded-md px-3 text-sm font-medium text-white outline-hidden focus-visible:ring-2 disabled:opacity-50',
            disabledFillClasses,
          )}
        >
          {start.isLoading && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
          {localize(
            start.isLoading ? 'com_ui_letibot_projects_starting' : 'com_ui_letibot_projects_start',
          )}
        </button>
      </div>
    </form>
  );
}
