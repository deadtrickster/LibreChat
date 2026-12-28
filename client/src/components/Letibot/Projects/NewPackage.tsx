import { useId, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks';
import { useStartLetibotPackageMutation } from '~/data-provider/Letibot/projects';
import type { LetibotPackageStarted, LetibotProject } from '~/data-provider/Letibot/projects';
import useOpenLetibotSession from '~/hooks/Letibot/useOpenLetibotSession';
import { PACKAGE_NAME, autoBox, packageMode, packageRepos } from './model';
import { FIELD, LABEL, QUIET_BUTTON, SUBMIT_BUTTON, failureOf } from './NewSession';
import type { Failure } from './NewSession';

/* Ours where the head's sentence would not help; head-api's own sentence for the rest. */
const PACKAGE_FAILURE: Record<string, TranslationKeys> = {
  package_unsupported: 'com_ui_letibot_projects_package_unsupported',
  invalid_package: 'com_ui_letibot_projects_package_name_invalid',
  not_owner: 'com_ui_letibot_sessions_not_owner',
};

/**
 * A package of the project: a session on a branch and in a worktree of its own, cut from one of
 * the project's repo folders, with a brief as its first turn. On success the page shows the branch
 * and the package's session opens.
 */
export default function NewPackage({
  endpoint,
  project,
  onStarted,
  onDone,
}: {
  endpoint: string;
  project: LetibotProject;
  onStarted: (started: LetibotPackageStarted) => void;
  onDone: () => void;
}) {
  const localize = useLocalize();
  const id = useId();
  const repos = packageRepos(project);
  const [box, setBox] = useState(
    repos.some((repo) => repo.box === autoBox(project)) ? autoBox(project) : (repos[0]?.box ?? ''),
  );
  const [name, setName] = useState('');
  const [brief, setBrief] = useState('');
  const [model, setModel] = useState(project.model);
  const [mode, setMode] = useState(packageMode(project));
  const [failure, setFailure] = useState<Failure | null>(null);
  const start = useStartLetibotPackageMutation(endpoint, project.name);
  const openSession = useOpenLetibotSession(endpoint);
  const folder = repos.find((repo) => repo.box === box)?.path ?? '';

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (start.isLoading) {
      return;
    }
    if (!PACKAGE_NAME.test(name.trim())) {
      setFailure({ code: 'invalid_package', message: '' });
      return;
    }
    setFailure(null);
    start.mutate(
      { package: name.trim(), folder, brief, model, mode },
      {
        onSuccess: (started) => {
          onStarted(started);
          void openSession(started.session);
        },
        onError: (error) => setFailure(failureOf(error)),
      },
    );
  };

  const failureMessage = (shown: Failure): string => {
    const known = PACKAGE_FAILURE[shown.code];
    if (known != null) {
      return localize(known);
    }
    return shown.message || localize('com_ui_letibot_projects_package_failed');
  };

  return (
    <form
      data-testid="letibot-project-new-package"
      onSubmit={submit}
      className="border-border-light mx-2 mb-2 space-y-2 rounded-lg border p-2"
    >
      <div>
        <label htmlFor={`${id}-name`} className={LABEL}>
          {localize('com_ui_letibot_projects_package_name')}
        </label>
        <input
          id={`${id}-name`}
          data-testid="letibot-project-package-name"
          value={name}
          maxLength={64}
          autoComplete="off"
          spellCheck={false}
          placeholder="fix-login"
          aria-describedby={`${id}-name-hint`}
          onChange={(event) => {
            setName(event.target.value);
            setFailure(null);
          }}
          className={FIELD}
        />
        <p id={`${id}-name-hint`} className="text-text-secondary mt-0.5 text-xs">
          {localize('com_ui_letibot_projects_package_name_hint')}
        </p>
      </div>
      <div>
        <label htmlFor={`${id}-repo`} className={LABEL}>
          {localize('com_ui_letibot_projects_package_repo')}
        </label>
        <select
          id={`${id}-repo`}
          data-testid="letibot-project-package-repo"
          value={box}
          onChange={(event) => setBox(event.target.value)}
          className={FIELD}
        >
          {repos.map((repo) => (
            <option key={repo.box} value={repo.box}>
              {`${repo.box} · ${repo.path}`}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor={`${id}-brief`} className={LABEL}>
          {localize('com_ui_letibot_projects_package_brief')}
        </label>
        <textarea
          id={`${id}-brief`}
          data-testid="letibot-project-package-brief"
          rows={4}
          required
          value={brief}
          placeholder={localize('com_ui_letibot_projects_package_brief_placeholder')}
          onChange={(event) => setBrief(event.target.value)}
          className={`${FIELD} resize-y`}
        />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="min-w-0">
          <label htmlFor={`${id}-model`} className={LABEL}>
            {localize('com_ui_model')}
          </label>
          <input
            id={`${id}-model`}
            data-testid="letibot-project-package-model"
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
            data-testid="letibot-project-package-mode"
            value={mode}
            onChange={(event) => setMode(event.target.value)}
            className={FIELD}
          />
        </div>
      </div>
      {failure != null && (
        <p
          data-testid="letibot-project-package-error"
          data-code={failure.code}
          role="status"
          className="text-status-error text-xs break-words"
        >
          {failureMessage(failure)}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button
          type="button"
          data-testid="letibot-project-package-cancel"
          onClick={onDone}
          className={QUIET_BUTTON}
        >
          {localize('com_ui_cancel')}
        </button>
        <button
          type="submit"
          data-testid="letibot-project-package-start"
          disabled={start.isLoading || folder === '' || brief.trim() === '' || name.trim() === ''}
          className={SUBMIT_BUTTON}
        >
          {start.isLoading && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
          {localize(
            start.isLoading
              ? 'com_ui_letibot_projects_starting'
              : 'com_ui_letibot_projects_package_start',
          )}
        </button>
      </div>
    </form>
  );
}
