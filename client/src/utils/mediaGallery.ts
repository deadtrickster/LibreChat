import { ContentTypes, imageExtRegex } from 'librechat-data-provider';
import type { TAttachment, TFile, TMessage } from 'librechat-data-provider';
import { STL_ICON_DATA_URL } from './stlIcon';
import { isStlFile } from './stl';

/** One image the conversation shows, in the order the messages display it. */
export type GalleryMediaItem = {
  src: string;
  alt: string;
  /** The model a slide stands for, when its picture is a thumbnail or the cube glyph. */
  stl?: Partial<TFile>;
};

export type CollectGalleryMediaOptions = {
  /** Maps a stored path to the URL the app renders it from. */
  resolve?: (src: string) => string;
  /** Local blob preview for a file id, matching what the message renders. */
  previewFor?: (fileId?: string) => string | undefined;
  /** Rendered thumbnail for an STL file id; the cube glyph when one is not cached yet. */
  stlPosterFor?: (file: Partial<TFile>) => string | undefined;
};

type ImageLike = Partial<TFile> & { filepath?: string | null; preview?: string; file_id?: string };

const IMAGE_FALLBACK_ALT = 'Image';
const ROOT_MESSAGE = '';

/** Mirrors the message file renderer: an upload draws inline only when it is an
 *  image and was not routed to the model as extracted text. */
function isImageUpload(file: ImageLike): boolean {
  return file.type?.startsWith('image/') === true && file.llmDeliveryPath !== 'text';
}

/** Mirrors the attachment renderers: an image extension and a fetchable path. */
function isImageAttachment(attachment: TAttachment): boolean {
  const file = attachment as ImageLike;
  const path = file.filepath ?? file.preview;
  return typeof path === 'string' && path.length > 0 && imageExtRegex.test(file.filename ?? '');
}

/**
 * Collects the images a conversation renders, in message order: uploads first on a
 * user message, then each content part (an image file, an image URL, or the tool
 * call's own attachments), then any attachment not claimed by a part.
 */
export function collectGalleryMedia(
  messages: readonly (TMessage | null | undefined)[] | null | undefined,
  options: CollectGalleryMediaOptions = {},
): GalleryMediaItem[] {
  const resolve = options.resolve ?? ((src: string) => src);
  const items: GalleryMediaItem[] = [];
  const seen = new Set<string>();
  const seenModels = new Set<string>();

  const add = (raw: string | null | undefined, alt?: string | null) => {
    if (!raw) {
      return;
    }
    const src = resolve(raw);
    if (!src || seen.has(src)) {
      return;
    }
    seen.add(src);
    items.push({ src, alt: alt != null && alt.length > 0 ? alt : IMAGE_FALLBACK_ALT });
  };

  const addModel = (file: Partial<TFile> | null | undefined) => {
    if (!file || !isStlFile(file)) {
      return;
    }
    const key = file.file_id ?? file.filepath ?? file.filename ?? '';
    if (!key || seenModels.has(key)) {
      return;
    }
    seenModels.add(key);
    const poster = options.stlPosterFor?.(file);
    items.push({
      src: poster ?? STL_ICON_DATA_URL,
      alt: file.filename ?? 'STL',
      stl: file,
    });
  };

  for (const message of messages ?? []) {
    if (!message) {
      continue;
    }

    for (const file of (message.files ?? []) as ImageLike[]) {
      if (!file) {
        continue;
      }
      if (isImageUpload(file)) {
        add(options.previewFor?.(file.file_id) ?? file.preview ?? file.filepath, file.filename);
      } else {
        addModel(file);
      }
    }

    const attachments = message.attachments ?? [];
    const claimed = new Set<TAttachment>();

    for (const part of message.content ?? []) {
      if (part == null) {
        continue;
      }
      if (part.type === ContentTypes.IMAGE_FILE && 'image_file' in part) {
        const imageFile = part.image_file as ImageLike;
        add(options.previewFor?.(imageFile.file_id) ?? imageFile.filepath, imageFile.filename);
      } else if (part.type === ContentTypes.IMAGE_URL && 'image_url' in part) {
        const url = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url;
        add(url);
      } else if (part.type === ContentTypes.TOOL_CALL && 'tool_call' in part) {
        const callId = part.tool_call?.id;
        if (!callId || callId === ROOT_MESSAGE) {
          continue;
        }
        for (const attachment of attachments) {
          if (!attachment || attachment.toolCallId !== callId || claimed.has(attachment)) {
            continue;
          }
          claimed.add(attachment);
          if (isImageAttachment(attachment)) {
            add((attachment as ImageLike).filepath, attachment.filename);
          } else {
            addModel(attachment as Partial<TFile>);
          }
        }
      }
    }

    for (const attachment of attachments) {
      if (!attachment || claimed.has(attachment)) {
        continue;
      }
      if (isImageAttachment(attachment)) {
        add((attachment as ImageLike).filepath, attachment.filename);
      } else {
        addModel(attachment as Partial<TFile>);
      }
    }
  }

  return items;
}
