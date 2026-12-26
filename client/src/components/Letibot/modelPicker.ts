import type { LetibotModelOption } from 'librechat-data-provider';

/** How many recently picked models the default view keeps beside the current one. */
export const RECENT_MODELS_SHOWN = 3;
const RECENT_MODELS_KEPT = 12;
const RECENT_MODELS_KEY = 'letibot:recent-models';

/** Who serves a model: head-api's `provider`, else the id's prefix (`glm/glm-5.4` is `glm`). */
export function providerOf(model: LetibotModelOption): string {
  if (model.provider) {
    return model.provider;
  }
  const slash = model.id.indexOf('/');
  return slash > 0 ? model.id.slice(0, slash) : model.id;
}

export const isAvailable = (model: LetibotModelOption): boolean => model.available !== false;

/** One entry per id, and per provider one per label: a door listed twice is one choice. */
export function dedupeModels(models: readonly LetibotModelOption[]): LetibotModelOption[] {
  const ids = new Set<string>();
  const labels = new Set<string>();
  return models.filter((model) => {
    const label = `${providerOf(model)}\u0000${model.label.trim().toLowerCase()}`;
    if (ids.has(model.id) || labels.has(label)) {
      return false;
    }
    ids.add(model.id);
    labels.add(label);
    return true;
  });
}

export type PickerSection = 'recent' | 'self' | 'cloud';

export type PickerRow =
  | { kind: 'heading'; key: string; section: PickerSection }
  | { kind: 'model'; key: string; model: LetibotModelOption; current: boolean; nested: boolean }
  | {
      kind: 'group';
      key: string;
      /** The provider's name. */
      name: string;
      section: PickerSection;
      count: number;
      expanded: boolean;
      /** Every door in it is down. */
      down: boolean;
    };

/** Every word of the query is in the id, the label or the provider. */
function matches(model: LetibotModelOption, query: string): boolean {
  const hay = `${model.id} ${model.label} ${providerOf(model)}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => hay.includes(word));
}

/**
 * The picker's rows. With no query: the current model and the few picked lately, the self-hosted
 * doors that answer, and one row per cloud provider that opens to its models, so the list fits a
 * phone. With a query: every match, down doors marked, under the same two group headings.
 */
export function pickerRows(options: {
  models: readonly LetibotModelOption[];
  current: string;
  recent: readonly string[];
  query: string;
  expanded: ReadonlySet<string>;
}): PickerRow[] {
  const models = dedupeModels(options.models);
  const { current, expanded } = options;
  const query = options.query.trim();
  const row = (model: LetibotModelOption, nested = false): PickerRow => ({
    kind: 'model',
    key: `model-${model.id}`,
    model,
    current: model.id === current,
    nested,
  });
  const rows: PickerRow[] = [];

  if (query !== '') {
    for (const section of ['self', 'cloud'] as const) {
      const found = models.filter((m) => m.hosting === section && matches(m, query));
      if (found.length > 0) {
        rows.push({ kind: 'heading', key: `heading-${section}`, section });
        rows.push(...found.map((model) => row(model)));
      }
    }
    return rows;
  }

  const byId = new Map(models.map((model) => [model.id, model]));
  const shown = new Set<string>();
  const top: LetibotModelOption[] = [];
  const pinned = byId.get(current) ?? (current ? null : undefined);
  if (pinned) {
    top.push(pinned);
  } else if (pinned === null) {
    /* A current door the list does not name is still what runs, and it is shown as such. */
    top.push({ id: current, label: current, window: null, hosting: 'self' });
  }
  for (const id of options.recent) {
    const model = byId.get(id);
    if (model && id !== current && top.length < RECENT_MODELS_SHOWN + 1) {
      top.push(model);
    }
  }
  if (top.length > 0) {
    rows.push({ kind: 'heading', key: 'heading-recent', section: 'recent' });
    for (const model of top) {
      rows.push(row(model));
      shown.add(model.id);
    }
  }

  const grouped = (section: 'self' | 'cloud', list: LetibotModelOption[]) => {
    const providers = new Map<string, LetibotModelOption[]>();
    for (const model of list) {
      const name = providerOf(model);
      providers.set(name, [...(providers.get(name) ?? []), model]);
    }
    const out: PickerRow[] = [];
    for (const [name, members] of providers) {
      const rest = members.filter((model) => !shown.has(model.id));
      if (rest.length === 0) {
        continue;
      }
      if (rest.length === 1 && members.length === 1) {
        out.push(row(rest[0]));
        continue;
      }
      const key = `${section}:${name}`;
      const open = expanded.has(key);
      out.push({
        kind: 'group',
        key,
        name,
        section,
        count: rest.length,
        expanded: open,
        down: rest.every((model) => !isAvailable(model)),
      });
      if (open) {
        out.push(...rest.map((model) => row(model, true)));
      }
    }
    return out;
  };

  const selfUp = grouped(
    'self',
    models.filter((m) => m.hosting === 'self' && isAvailable(m)),
  );
  /* A door that is down is left to the search, where it is marked: the default list is short. */
  if (selfUp.length > 0) {
    rows.push({ kind: 'heading', key: 'heading-self', section: 'self' });
    rows.push(...selfUp);
  }
  const cloud = grouped(
    'cloud',
    models.filter((m) => m.hosting === 'cloud'),
  );
  if (cloud.length > 0) {
    rows.push({ kind: 'heading', key: 'heading-cloud', section: 'cloud' });
    rows.push(...cloud);
  }
  return rows;
}

/** The models this browser picked lately, newest first. */
export function readRecentModels(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_MODELS_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function rememberRecentModel(id: string): string[] {
  const next = [id, ...readRecentModels().filter((one) => one !== id)].slice(0, RECENT_MODELS_KEPT);
  try {
    localStorage.setItem(RECENT_MODELS_KEY, JSON.stringify(next));
  } catch {
    /* A browser that keeps nothing still switches; it only forgets the order. */
  }
  return next;
}
