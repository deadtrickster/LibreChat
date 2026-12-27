/* The diff card lives in the chat package; this path stays for client importers. */
export {
  FileDiff as default,
  COLLAPSED_LINES,
  editCounts,
  fileDiffFromContract,
  fileDiffHunkFrom,
  fileEditFrom,
  fileEditsFromParsed,
  fileEditsFromPart,
  FileDiffRevealProvider,
  gitDiffText,
  hunkHeader,
  splitPath,
  useFileDiffReveal,
  scrollUnderHeader,
} from '@librechat/chat/components';
export type { FileDiffEdit, FileDiffHunk, FileDiffLine } from '@librechat/chat/components';
