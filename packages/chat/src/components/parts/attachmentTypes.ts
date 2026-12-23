import { imageExtRegex } from 'librechat-data-provider';
import type { TAttachment, TAttachmentMetadata, TFile } from 'librechat-data-provider';

/**
 * Empty-folder placeholders the bash executor drops in the stateless
 * sandbox so a `mkdir` survives across runs. The user has no reason to
 * see these. They are an implementation detail of `@librechat/agents`,
 * so we filter them out before any UI rendering.
 *
 * Anchored to the *post-sanitization* form `_.dirkeep-<6 hex>` /
 * `_.gitkeep-<6 hex>` produced by `sanitizeArtifactPath` (the leading
 * `.` is always rewritten to `_` and a disambiguator is always
 * appended because the dotfile rewrite counts as a mutation). A bare
 * `.dirkeep` / `.gitkeep` never originates from the sandbox, it's
 * almost always project scaffolding the user uploaded, so the
 * underscore prefix and the hex suffix are the discriminating signal.
 */
const SANDBOX_PLACEHOLDER_LEAVES = /^_\.(?:dirkeep|gitkeep)-[0-9a-f]{6}$/i;

/**
 * Recovers the user-visible filename from the backend's sanitized form.
 *
 * Anchored ONLY to the leading `_.` shape because that prefix is the
 * unambiguous fingerprint of `sanitizeArtifactPath`'s leading-dot
 * rewrite (`.dirkeep` → `_.dirkeep-88b30b`,
 * `.config.txt` → `_.config-abcdef.txt`). No legitimate user-named
 * file looks like `_.foo`, so the prefix + trailing `-<6 hex>`
 * combination is safe to strip.
 *
 * Captures the leaf in two halves so the optional extension survives
 * the rewrite:
 *  - group 1: stem after the leading `_.` and before the suffix
 *  - group 2: optional extension (`.txt`, `.csv`, …)
 *
 * **Deliberately does NOT cover the non-dotfile sanitization case**
 * (`report 1.csv` → `report_1-<hash>.csv`). A hex-shaped tail before
 * an extension has no structural discriminator vs. a user-named
 * `report-deadbe.csv`, and stripping it would silently collapse two
 * distinct user files (`report-deadbe.csv`, `report-beef01.csv`) onto
 * the same chip label. Showing the suffix-bearing form is uglier but
 * correct; recovering it cleanly would require a backend
 * `wasSanitized` metadata flag we don't have today.
 */
const SANITIZED_DOTFILE_PATTERN = /^_\.(.+?)-[0-9a-f]{6}(\.[^.]+)?$/;

/**
 * Last segment of a forward-slash path. The backend stores filenames as
 * forward-slash paths regardless of host OS, so we don't need full
 * `path.basename` here, just the final segment.
 */
const leafOf = (filename: string | undefined): string => {
  const raw = filename ?? '';
  const slash = raw.lastIndexOf('/');
  return slash < 0 ? raw : raw.slice(slash + 1);
};

/**
 * `true` when the attachment is a sandbox-internal placeholder (empty
 * folder marker) the user shouldn't see as its own file chip.
 *
 * `bytes` must be *explicitly* zero to qualify, `undefined` means
 * "size unknown" (web-search results, archived attachments where the
 * schema omits the byte count) and we render those normally rather
 * than hiding them on a name match alone.
 */
export const isInternalSandboxArtifact = (attachment: TAttachment): boolean => {
  const file = attachment as TFile & TAttachmentMetadata;
  if (file.bytes !== 0) {
    return false;
  }
  return SANDBOX_PLACEHOLDER_LEAVES.test(leafOf(attachment.filename));
};

/**
 * Display-only filename. Strips the collision-disambiguator suffix from
 * names the backend's leading-dot rewrite produced, so a sandbox-internal
 * `_.dirkeep-88b30b` reads as `.dirkeep` in the chip. The original
 * `attachment.filename` stays intact for download/lookup; this just
 * relabels what the user reads.
 *
 * Names that don't match the dotfile pattern pass through unchanged,
 * notably `report-deadbe.csv` (potential user file with a hex-shaped
 * tail) and `report_1-<hash>.csv` (sanitized non-dotfile, where we
 * lack the structural signal needed to strip safely).
 */
export const displayFilename = (filename: string | undefined): string => {
  const raw = filename ?? '';
  if (!raw) {
    return raw;
  }
  const slash = raw.lastIndexOf('/');
  const dir = slash < 0 ? '' : raw.slice(0, slash);
  const leaf = slash < 0 ? raw : raw.slice(slash + 1);
  const match = leaf.match(SANITIZED_DOTFILE_PATTERN);
  // Reconstruct: leading `.` (drops the sanitization-added `_`) + stem
  // + optional extension. When no match, leaf stays as-is.
  const cleanedLeaf = match ? `.${match[1]}${match[2] ?? ''}` : leaf;
  return dir ? `${dir}/${cleanedLeaf}` : cleanedLeaf;
};

/**
 * Salience weight for sorting attachments within a bucket. `0` for
 * normal entries (renders first), `1` only for entries that explicitly
 * report `bytes === 0` (empty placeholders, sink to the bottom).
 *
 * Treating an absent `bytes` field as neutral (`0`) keeps non-code-exec
 * sources (web-search inline results, uploaded files where the schema
 * omits the byte count) from silently sinking past real content. The
 * filter is intentionally narrow: only an explicit zero counts as empty.
 *
 * The internal cast targets the `TFile & TAttachmentMetadata` arm of
 * `TAttachment` (the only one that declares `bytes`) rather than an
 * anonymous `{ bytes?: number }` shape. Tying the cast to the concrete
 * source type means a future `bytes` retype on `TFile` (e.g., to
 * `bigint`) would surface here at compile time instead of being
 * silently papered over.
 */
export const attachmentSalience = (item: TAttachment): number => {
  const bytes = (item as TFile & TAttachmentMetadata).bytes;
  return bytes === 0 ? 1 : 0;
};

/**
 * Stable comparator for arrays of `TAttachment` values. Equivalent to
 * `(a, b) => attachmentSalience(a) - attachmentSalience(b)` but
 * exported once so the lambda doesn't need to be repeated at every
 * call site.
 */
export const bySalience = (a: TAttachment, b: TAttachment): number =>
  attachmentSalience(a) - attachmentSalience(b);

/**
 * Comparator variant for buckets that wrap the attachment in a record
 * (e.g. `{ attachment, type }` panel entries). Reads salience off the
 * inner `attachment` field so wrapped buckets sort the same way the
 * bare ones do.
 */
export const byEntrySalience = <T extends { attachment: TAttachment }>(a: T, b: T): number =>
  attachmentSalience(a.attachment) - attachmentSalience(b.attachment);

const VIDEO_EXT = /\.(mp4|webm|mov|m4v|ogv)$/i;
const AUDIO_EXT = /\.(mp3|wav|ogg|m4a|aac|flac|opus)$/i;

/** A path the browser can ask for: a stored file, a served route, or a head's media route. */
const hasFetchablePath = (attachment: TAttachment): boolean => {
  const { filepath } = attachment as Partial<TFile>;
  return typeof filepath === 'string' && filepath.length > 0;
};

/**
 * An attachment is treated as an image when it names a picture and has a path to
 * read it from. Its width and height, when the record carries them, only let the
 * image reserve its box before the bytes land; a picture without them still
 * draws as a picture rather than as a file chip.
 */
export const isImageAttachment = (attachment: TAttachment): boolean => {
  if (!attachment.filename) {
    return false;
  }
  return imageExtRegex.test(attachment.filename) && hasFetchablePath(attachment);
};

/** A clip the browser plays itself: a video type or file name with a path to read. */
export const isVideoAttachment = (attachment: TAttachment): boolean => {
  if (!hasFetchablePath(attachment)) {
    return false;
  }
  const { type, filename } = attachment as Partial<TFile>;
  return type?.startsWith('video/') === true || VIDEO_EXT.test(filename ?? '');
};

/** A sound the browser plays itself: an audio type or file name with a path to read. */
export const isAudioAttachment = (attachment: TAttachment): boolean => {
  if (!hasFetchablePath(attachment)) {
    return false;
  }
  const { type, filename } = attachment as Partial<TFile>;
  return type?.startsWith('audio/') === true || AUDIO_EXT.test(filename ?? '');
};

/** A file's size in words, as a chip writes it: `18.0 KB`, `1.5 MB`, `332 B`; '' when unknown. */
export const formatAttachmentSize = (bytes: number | null | undefined): string => {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) {
    return '';
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  if (bytes < 1048576) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / 1048576).toFixed(1)} MB`;
};

/**
 * An attachment renders inline as text when the backend has populated a
 * non-empty `text` field on the underlying file record. Empty strings are
 * treated as "no inline text available" and fall through to the download UI.
 */
export const isTextAttachment = (attachment: TAttachment): boolean => {
  const { text } = attachment as TFile & TAttachmentMetadata;
  return typeof text === 'string' && text.length > 0;
};

/**
 * Per-rendered-occurrence React key for an attachment. The `file_id`
 * provides stability across re-renders for the common case (each tool
 * call's output has unique file ids), and the index suffix disambiguates
 * the rare case where the same `file_id` appears twice in one bucket
 * (e.g. a tool call writing the same path twice). Without the suffix the
 * duplicates would share a key and React would reconcile them as a single
 * child, undermining the latest-mention dedup since the two cards would
 * share an instance instead of contesting the claim.
 */
export const renderAttachmentKey = (
  prefix: string,
  attachment: TAttachment,
  index: number,
): string => {
  const fileId = (attachment as TFile & TAttachmentMetadata).file_id;
  return `${prefix}-${fileId ?? 'noid'}-${index}`;
};
