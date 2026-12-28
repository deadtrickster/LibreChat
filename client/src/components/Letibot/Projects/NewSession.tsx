import { useId, useRef, useState } from 'react';
import { useSetAtom } from 'jotai';
import { Loader2 } from 'lucide-react';
import { cn, disabledFillClasses } from '@librechat/client';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks';
import { letibotErrorCode } from '~/data-provider/Letibot/sessions';
import {
  checkLetibotFolder,
  useSaveLetibotProjectMutation,
  useStartLetibotSessionMutation,
} from '~/data-provider/Letibot/projects';
import type { LetibotFolderCheck, LetibotProject } from '~/data-provider/Letibot/projects';
import useOpenLetibotSession from '~/hooks/Letibot/useOpenLetibotSession';
import {
  PROJECT_NAME,
  autoBox,
  canSaveAsProject,
  projectBoxes,
  projectNameFor,
  startFolder,
  startRequest,
} from './model';
import { letibotOpenProjectAtom } from './state';

const START_FAILURE: Record<string, TranslationKeys> = {
  unknown_folder: 'com_ui_letibot_projects_start_unknown_folder',
  unknown_host: 'com_ui_letibot_projects_start_unknown_host',
  unknown_project: 'com_ui_letibot_projects_start_unknown_project',
  no_folder_on_host: 'com_ui_letibot_projects_start_no_folder_on_host',
  not_owner: 'com_ui_letibot_sessions_not_owner',
};

const CHECK_FAILURE: Record<string, TranslationKeys> = {
  invalid_request: 'com_ui_letibot_projects_folder_relative',
  unknown_host: 'com_ui_letibot_projects_start_unknown_host',
  host_unreachable: 'com_ui_letibot_projects_folder_unreachable',
  not_owner: 'com_ui_letibot_sessions_not_owner',
};

const SAVE_FAILURE: Record<string, TranslationKeys> = {
  invalid_project: 'com_ui_letibot_projects_save_invalid',
  project_exists: 'com_ui_letibot_projects_save_exists',
  host_unreachable: 'com_ui_letibot_projects_folder_unreachable',
  not_owner: 'com_ui_letibot_sessions_not_owner',
};

export const FIELD =
  'border-border-light bg-surface-primary text-text-primary focus-visible:ring-text-primary min-h-10 w-full min-w-0 rounded-md border px-2 py-1.5 text-sm outline-hidden focus-visible:ring-2';
export const LABEL = 'text-text-secondary block text-xs font-medium';
export const QUIET_BUTTON =
  'text-text-secondary hover:bg-surface-hover focus-visible:ring-text-primary inline-flex min-h-10 items-center rounded-md px-3 text-sm outline-hidden focus-visible:ring-2';
export const SUBMIT_BUTTON = cn(
  'bg-surface-submit hover:bg-surface-submit-hover focus-visible:ring-text-primary inline-flex min-h-10 items-center gap-1 rounded-md px-3 text-sm font-medium text-white outline-hidden focus-visible:ring-2 disabled:opacity-50',
  disabledFillClasses,
);

export type Failure = { code: string; message: string };

/** The code and sentence of a refused call, as the routes answer them. */
export function failureOf(error: unknown): Failure {
  const body = (error as { response?: { data?: { error?: { message?: string } } } })?.response?.data
    ?.error;
  return { code: letibotErrorCode(error), message: body?.message ?? '' };
}

/** A refusal as one line: head-api's own sentence for a folder that is not one, else ours. */
function failureLine(
  failure: Failure,
  known: Record<string, TranslationKeys>,
  fallback: TranslationKeys,
  localize: ReturnType<typeof useLocalize>,
): string {
  if (failure.code === 'unknown_folder' && failure.message !== '') {
    return failure.message;
  }
  if (known[failure.code] != null) {
    return localize(known[failure.code]);
  }
  return failure.message || localize(fallback);
}

type Check =
  | { state: 'checking'; key: string }
  | { state: 'done'; key: string; check: LetibotFolderCheck }
  | { state: 'failed'; key: string; failure: Failure };

const checkKey = (box: string, folder: string) => `${box}\n${folder.trim()}`;

/**
 * A new letibot session in the project, or in another folder on one of its boxes. The box is the
 * project's preferred one unless another of its boxes is chosen; a box without a folder of the
 * project is never offered. Another folder is checked on the box before a start, and one no
 * registered project holds can be saved as a project of its own.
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
  const [where, setWhere] = useState<'project' | 'other'>('project');
  const [other, setOther] = useState('');
  const [check, setCheck] = useState<Check | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  const [saveFailure, setSaveFailure] = useState<Failure | null>(null);
  const [model, setModel] = useState(project.model);
  const [mode, setMode] = useState(project.mode);
  const [prompt, setPrompt] = useState('');
  const [failure, setFailure] = useState<Failure | null>(null);
  const start = useStartLetibotSessionMutation(endpoint, project.name);
  const save = useSaveLetibotProjectMutation(endpoint);
  const openSession = useOpenLetibotSession(endpoint);
  const setOpenProject = useSetAtom(letibotOpenProjectAtom);
  /** The newest check asked for: an older answer that lands later is dropped, and a start made
   *  while it runs waits for it instead of asking again. */
  const asked = useRef<{ key: string; answer: Promise<LetibotFolderCheck | null> } | null>(null);

  const folder = startFolder(project, box);
  const key = checkKey(box, other);
  const current = check != null && check.key === key ? check : null;
  const checked = current?.state === 'done' ? current.check : null;

  const runCheck = (): Promise<LetibotFolderCheck | null> => {
    if (other.trim() === '' || box === '') {
      return Promise.resolve(null);
    }
    if (current?.state === 'done') {
      return Promise.resolve(current.check);
    }
    if (asked.current?.key === key) {
      return asked.current.answer;
    }
    setCheck({ state: 'checking', key });
    const answer = checkLetibotFolder(endpoint, box, other.trim()).then(
      (found) => {
        if (asked.current?.key === key) {
          setCheck({ state: 'done', key, check: found });
        }
        return found;
      },
      (error: unknown) => {
        if (asked.current?.key === key) {
          setCheck({ state: 'failed', key, failure: failureOf(error) });
          asked.current = null;
        }
        return null;
      },
    );
    asked.current = { key, answer };
    return answer;
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (start.isLoading) {
      return;
    }
    setFailure(null);
    let found: LetibotFolderCheck | null = null;
    if (where === 'other') {
      found = await runCheck();
      if (found == null || !found.ok) {
        return;
      }
    } else if (!project.registered && folder === '') {
      return;
    }
    const target = startRequest(
      project,
      box,
      found != null ? { path: found.path || other.trim() } : null,
    );
    start.mutate(
      { ...target, model, mode, prompt },
      {
        onSuccess: (session) => {
          onDone();
          void openSession(session);
        },
        onError: (error) => setFailure(failureOf(error)),
      },
    );
  };

  const saveProject = () => {
    if (checked == null || naming == null || save.isLoading) {
      return;
    }
    const name = naming.trim();
    if (!PROJECT_NAME.test(name)) {
      setSaveFailure({ code: 'invalid_project', message: '' });
      return;
    }
    setSaveFailure(null);
    save.mutate(
      { name, folders: { [checked.box || box]: checked.path || other.trim() } },
      {
        onSuccess: (saved) => setOpenProject(saved.name),
        onError: (error) => setSaveFailure(failureOf(error)),
      },
    );
  };

  const startDisabled =
    start.isLoading ||
    (where === 'other' && (other.trim() === '' || checked?.ok === false)) ||
    (where === 'project' && !project.registered && folder === '');

  return (
    <form
      data-testid="letibot-project-new-session"
      onSubmit={(event) => void submit(event)}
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
      </div>
      <fieldset className="min-w-0">
        <legend className={LABEL}>{localize('com_ui_letibot_projects_folder')}</legend>
        <div
          data-testid="letibot-project-new-where"
          className="border-border-light mt-0.5 grid grid-cols-2 gap-1 rounded-md border p-0.5"
        >
          {(['project', 'other'] as const).map((choice) => (
            <label
              key={choice}
              className={cn(
                'focus-within:ring-text-primary flex min-h-10 min-w-0 cursor-pointer items-center justify-center rounded px-2 text-center text-sm focus-within:ring-2',
                where === choice
                  ? 'bg-surface-active-alt text-text-primary font-medium'
                  : 'text-text-secondary hover:bg-surface-hover',
              )}
            >
              <input
                type="radio"
                name={`${id}-where`}
                value={choice}
                data-testid={`letibot-project-new-where-${choice}`}
                checked={where === choice}
                onChange={() => {
                  setWhere(choice);
                  setFailure(null);
                }}
                className="sr-only"
              />
              <span className="truncate">
                {localize(
                  choice === 'project'
                    ? 'com_ui_letibot_projects_folder_project'
                    : 'com_ui_letibot_projects_folder_other',
                )}
              </span>
            </label>
          ))}
        </div>
        {where === 'project' ? (
          <p
            data-testid="letibot-project-new-folder"
            className="text-text-secondary mt-0.5 truncate text-xs"
            title={folder}
          >
            {folder}
          </p>
        ) : (
          <div className="mt-1 space-y-1">
            <label htmlFor={`${id}-other`} className={LABEL}>
              {localize('com_ui_letibot_projects_folder_other_label', { box })}
            </label>
            <input
              id={`${id}-other`}
              data-testid="letibot-project-new-other"
              value={other}
              autoComplete="off"
              spellCheck={false}
              placeholder={localize('com_ui_letibot_projects_folder_placeholder')}
              onChange={(event) => {
                setOther(event.target.value);
                setNaming(null);
                setSaveFailure(null);
              }}
              onBlur={() => void runCheck()}
              className={FIELD}
            />
            <FolderCheck current={current} />
            {checked != null && canSaveAsProject(checked) && naming == null && (
              <button
                type="button"
                data-testid="letibot-project-save-open"
                onClick={() => {
                  setNaming(projectNameFor(checked.path || other));
                  setSaveFailure(null);
                }}
                className={cn(QUIET_BUTTON, 'border-border-light border')}
              >
                {localize('com_ui_letibot_projects_save')}
              </button>
            )}
            {checked != null && naming != null && (
              <div data-testid="letibot-project-save" className="space-y-1">
                <label htmlFor={`${id}-name`} className={LABEL}>
                  {localize('com_ui_letibot_projects_save_name')}
                </label>
                <div className="flex gap-2">
                  <input
                    id={`${id}-name`}
                    data-testid="letibot-project-save-name"
                    value={naming}
                    maxLength={64}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => setNaming(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        saveProject();
                      }
                    }}
                    className={FIELD}
                  />
                  <button
                    type="button"
                    data-testid="letibot-project-save-confirm"
                    disabled={save.isLoading || naming.trim() === ''}
                    onClick={saveProject}
                    className={cn(SUBMIT_BUTTON, 'shrink-0')}
                  >
                    {save.isLoading && (
                      <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                    )}
                    {localize(
                      save.isLoading
                        ? 'com_ui_letibot_projects_saving'
                        : 'com_ui_letibot_projects_save_confirm',
                    )}
                  </button>
                </div>
                {saveFailure != null && (
                  <p
                    data-testid="letibot-project-save-error"
                    role="status"
                    className="text-status-error text-xs break-words"
                  >
                    {failureLine(
                      saveFailure,
                      SAVE_FAILURE,
                      'com_ui_letibot_projects_save_failed',
                      localize,
                    )}
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </fieldset>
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
          {failureLine(failure, START_FAILURE, 'com_ui_letibot_projects_start_failed', localize)}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button
          type="button"
          data-testid="letibot-project-new-cancel"
          onClick={onDone}
          className={QUIET_BUTTON}
        >
          {localize('com_ui_cancel')}
        </button>
        <button
          type="submit"
          data-testid="letibot-project-new-start"
          disabled={startDisabled}
          className={SUBMIT_BUTTON}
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

/** The inline answer of a folder check: where it is and what holds it, or why it cannot be used. */
function FolderCheck({ current }: { current: Check | null }) {
  const localize = useLocalize();
  if (current == null) {
    return null;
  }
  if (current.state === 'checking') {
    return (
      <p
        data-testid="letibot-project-new-check"
        data-state="checking"
        role="status"
        className="text-text-secondary flex items-center gap-1 text-xs"
      >
        <Loader2 className="size-3 animate-spin" aria-hidden="true" />
        {localize('com_ui_letibot_projects_folder_checking')}
      </p>
    );
  }
  if (current.state === 'failed') {
    return (
      <p
        data-testid="letibot-project-new-check"
        data-state="failed"
        role="status"
        className="text-status-error text-xs break-words"
      >
        {failureLine(
          current.failure,
          CHECK_FAILURE,
          'com_ui_letibot_projects_folder_unreachable',
          localize,
        )}
      </p>
    );
  }
  const { check } = current;
  if (!check.ok) {
    return (
      <p
        data-testid="letibot-project-new-check"
        data-state="missing"
        role="status"
        className="text-status-error text-xs break-words"
      >
        {check.why || localize('com_ui_letibot_projects_folder_missing')}
      </p>
    );
  }
  const detail = [
    check.git ? localize('com_ui_letibot_projects_folder_git') : '',
    check.project ? localize('com_ui_letibot_projects_folder_in', { project: check.project }) : '',
  ].filter(Boolean);
  return (
    <p
      data-testid="letibot-project-new-check"
      data-state="ok"
      role="status"
      className="text-text-secondary text-xs break-all"
    >
      {localize('com_ui_letibot_projects_folder_ok', { path: check.path || check.folder })}
      {detail.length > 0 ? ` · ${detail.join(' · ')}` : ''}
    </p>
  );
}
