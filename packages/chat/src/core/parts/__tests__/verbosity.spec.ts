import { ContentTypes } from 'librechat-data-provider';
import type { TMessageContentParts } from 'librechat-data-provider';
import {
  DEFAULT_VERBOSITY,
  VERBOSITY_PROFILES,
  formatVisibility,
  keepsPart,
  parseVisibility,
  profileOf,
  profileSet,
  rungOf,
  toolGroupOpens,
  toolRowOpens,
  undrawable,
  visibleParts,
  withSwitch,
} from '../verbosity';
import type { VerbosityProfileName } from '../verbosity';

const part = (value: Record<string, unknown>) => value as unknown as TMessageContentParts;

const text = part({ type: ContentTypes.TEXT, text: 'the answer' });
const think = part({ type: ContentTypes.THINK, think: 'reasoning' });
const call = part({
  type: ContentTypes.TOOL_CALL,
  tool_call: { id: 'c1', name: 'bash', args: '{}', output: 'ok' },
});
const edit = part({
  type: ContentTypes.TOOL_CALL,
  tool_call: {
    id: 'c2',
    name: 'edit_file',
    args: '{}',
    output: 'Edited a.ts',
    edits: [{ path: 'a.ts', added: 1, removed: 1, hunks: [] }],
  },
});
const pending = part({
  type: ContentTypes.TOOL_CALL,
  tool_call: { id: 'c3', name: 'bash', args: '{}', approval: { id: 'a1' } },
});
const ask = part({
  type: ContentTypes.TOOL_CALL,
  tool_call: { id: 'c4', name: 'ask_user_question', args: '{}' },
});
const files = part({ type: ContentTypes.CHANGED_FILES, changed_files: [{ path: 'a.ts' }] });
const media = part({ type: ContentTypes.MEDIA, tool_media: [] });
const notice = part({ type: ContentTypes.NOTICE, notice: { text: 'provider is slow' } });
const card = part({ type: ContentTypes.CARD, card: { id: 'k1' } });
const error = part({ type: ContentTypes.ERROR, error: 'failed' });

const every = [text, think, call, edit, pending, ask, files, media, notice, card, error];

const drawn = (name: VerbosityProfileName) => every.filter((p) => keepsPart(p, profileSet(name)));

describe('the verbosity ladder', () => {
  it('has the TUI card’s five profiles, in its order, and starts at normal', () => {
    expect(VERBOSITY_PROFILES.map((p) => p.name)).toEqual([
      'conversation',
      'read-edits',
      'terse',
      'normal',
      'loud',
    ]);
    expect(DEFAULT_VERBOSITY).toBe('normal');
  });

  it('gives each profile the TUI’s set', () => {
    expect(profileSet('conversation')).toEqual({
      edits: 'hidden',
      tools: 'hidden',
      thinking: 'hidden',
      system: 'hidden',
    });
    expect(profileSet('read-edits').edits).toBe('open');
    expect(profileSet('terse')).toMatchObject({ tools: 'folded', thinking: 'hidden' });
    expect(profileSet('normal')).toMatchObject({ tools: 'folded', thinking: 'folded' });
    expect(profileSet('loud')).toMatchObject({ system: 'open' });
  });

  it('reads each profile’s rung off the ladder switches', () => {
    expect(rungOf(profileSet('conversation'))).toBe('conversation');
    expect(rungOf(profileSet('read-edits'))).toBe('conversation');
    expect(rungOf(profileSet('terse'))).toBe('terse');
    expect(rungOf(profileSet('normal'))).toBe('normal');
    expect(rungOf(profileSet('loud'))).toBe('loud');
  });

  it('keeps cards, notices, errors, asks and pending approvals at every rung', () => {
    for (const { name } of VERBOSITY_PROFILES) {
      const kept = drawn(name);
      for (const always of [text, pending, ask, notice, card, error]) {
        expect(kept).toContain(always);
      }
    }
  });

  it('draws each row kind from the rung the TUI draws it', () => {
    expect(drawn('conversation')).toEqual([text, pending, ask, notice, card, error]);
    expect(drawn('read-edits')).toEqual([text, edit, pending, ask, notice, card, error]);
    expect(drawn('terse')).toEqual([
      text,
      call,
      edit,
      pending,
      ask,
      files,
      media,
      notice,
      card,
      error,
    ]);
    expect(drawn('normal')).toEqual(every);
    expect(drawn('loud')).toEqual(every);
  });

  it('hides the changed-files list on both conversation rungs', () => {
    expect(keepsPart(files, profileSet('conversation'))).toBe(false);
    expect(keepsPart(files, profileSet('read-edits'))).toBe(false);
    expect(keepsPart(files, profileSet('terse'))).toBe(true);
  });

  it('hides edit cards at any rung while edits are hidden', () => {
    const vis = withSwitch(profileSet('loud'), 'edits', 'hidden');
    expect(keepsPart(edit, vis)).toBe(false);
    expect(keepsPart(call, vis)).toBe(true);
    expect(keepsPart(files, vis)).toBe(false);
  });

  it('folds tool rows from terse up and opens their payloads only at tools=open', () => {
    expect(toolGroupOpens(profileSet('read-edits'))).toBe(false);
    expect(toolGroupOpens(profileSet('normal'))).toBe(true);
    expect(toolRowOpens(profileSet('loud'))).toBe(false);
    expect(toolRowOpens(withSwitch(profileSet('normal'), 'tools', 'open'))).toBe(true);
  });

  it('refuses a set no rung draws, as the TUI does', () => {
    expect(undrawable(withSwitch(profileSet('read-edits'), 'thinking', 'folded'))).toBe('thinking');
    expect(undrawable(withSwitch(profileSet('terse'), 'system', 'open'))).toBe('system');
    for (const { name } of VERBOSITY_PROFILES) {
      expect(undrawable(profileSet(name))).toBeNull();
    }
  });

  it('names a set the way the TUI writes it, and reads the name back', () => {
    for (const { name } of VERBOSITY_PROFILES) {
      expect(formatVisibility(profileSet(name))).toBe(name);
      expect(parseVisibility(name)).toEqual(profileSet(name));
    }
    const custom = withSwitch(profileSet('normal'), 'tools', 'open');
    expect(formatVisibility(custom)).toBe('custom tools=open');
    expect(parseVisibility('custom tools=open')).toEqual(custom);
    expect(profileOf(custom)).toBeNull();
  });

  it('reads nothing it cannot draw', () => {
    expect(parseVisibility('raw')).toBeNull();
    expect(parseVisibility('custom')).toBeNull();
    expect(parseVisibility('custom edits=folded')).toBeNull();
    expect(parseVisibility('custom tools=hidden')).toBeNull();
    expect(parseVisibility(42)).toBeNull();
  });

  it('leaves hidden parts as holes and hands back the same array when nothing is hidden', () => {
    const content = [text, think, call];
    expect(visibleParts(content, profileSet('normal'))).toBe(content);
    const shown = visibleParts(content, profileSet('conversation'));
    expect(shown).toHaveLength(3);
    expect(shown?.[0]).toBe(text);
    expect(shown?.[1]).toBeUndefined();
    expect(shown?.[2]).toBeUndefined();
  });
});
