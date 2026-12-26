import React, { useEffect, useMemo, useState } from 'react';
import type { FileDiffHunk } from './FileDiff';
import { applyHighlightLanguages } from '../../core/markdown/highlightLanguages';

type HastNode =
  | { type: 'text'; value: string }
  | {
      type: 'element';
      tagName: string;
      properties?: { className?: string[] };
      children?: HastNode[];
    };

type LowlightModule = typeof import('lowlight');

let loaded: LowlightModule | null = null;

/** The same grammars the code blocks load; the module cache makes it one download. */
function loadLowlight(): Promise<LowlightModule> {
  return import('lowlight').then(async (mod) => {
    await applyHighlightLanguages(mod.lowlight);
    loaded = mod;
    return mod;
  });
}

function hastToReact(nodes: HastNode[]): React.ReactNode[] {
  return nodes.map((node, i) =>
    node.type === 'text'
      ? node.value
      : React.createElement(
          node.tagName,
          { key: i, className: node.properties?.className?.join(' ') },
          node.children ? hastToReact(node.children) : undefined,
        ),
  );
}

/** A highlighted tree cut at its newlines: one node list per source line, spans re-opened. */
export type { HastNode };

export function splitHastLines(nodes: HastNode[]): HastNode[][] {
  const lines: HastNode[][] = [[]];
  for (const node of nodes) {
    const pieces: HastNode[][] =
      node.type === 'text'
        ? node.value.split('\n').map((value) => (value ? [{ type: 'text', value }] : []))
        : splitHastLines(node.children ?? []).map((segment) =>
            segment.length > 0 ? [{ ...node, children: segment }] : [],
          );
    pieces.forEach((piece, index) => {
      if (index > 0) {
        lines.push([]);
      }
      lines[lines.length - 1].push(...piece);
    });
  }
  return lines;
}

function sideLines(mod: LowlightModule, texts: string[], lang: string): HastNode[][] | null {
  try {
    const tree = mod.lowlight.highlight(lang, texts.join('\n'));
    return splitHastLines(tree.children as HastNode[]);
  } catch {
    return null;
  }
}

/**
 * Tokens for every line of a diff, hunk by hunk. Each side is highlighted as a whole file
 * fragment (context plus its own lines), so a string or comment that spans lines keeps its colour.
 */
export function highlightHunks(
  mod: LowlightModule,
  hunks: FileDiffHunk[],
  lang: string,
): React.ReactNode[][][] | null {
  if (lang === 'plaintext' || !mod.lowlight.registered(lang)) {
    return null;
  }
  return hunks.map((hunk) => {
    const after = hunk.lines.filter((line) => line.op !== 'del');
    const before = hunk.lines.filter((line) => line.op !== 'add');
    const newSide = sideLines(
      mod,
      after.map((line) => line.text),
      lang,
    );
    const oldSide = sideLines(
      mod,
      before.map((line) => line.text),
      lang,
    );
    let a = 0;
    let b = 0;
    return hunk.lines.map((line) => {
      let tokens: HastNode[] | undefined;
      if (line.op === 'del') {
        tokens = oldSide?.[b++];
      } else {
        tokens = newSide?.[a++];
        if (line.op === 'context') {
          b++;
        }
      }
      return tokens ? hastToReact(tokens) : [line.text];
    });
  });
}

/** Highlighted lines once the grammars load; null draws the plain text meanwhile. */
export function useDiffHighlight(
  hunks: FileDiffHunk[],
  lang: string,
  enabled: boolean,
): React.ReactNode[][][] | null {
  const [mod, setMod] = useState<LowlightModule | null>(() => loaded);
  const wanted = enabled && lang !== 'plaintext';
  useEffect(() => {
    if (!wanted || mod) {
      return;
    }
    let active = true;
    loadLowlight().then(
      (loaded) => active && setMod(loaded),
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [wanted, mod]);
  return useMemo(
    () => (wanted && mod ? highlightHunks(mod, hunks, lang) : null),
    [wanted, mod, hunks, lang],
  );
}

/**
 * A path as a card header shows it: relative to the session's worktree, or for a file outside it
 * its parent folder and name, marked as outside. Without a worktree the path stays as given.
 */
export function displayPath(
  path: string,
  workspace: string | undefined,
): { text: string; outside: boolean } {
  const root = (workspace ?? '').replace(/\/+$/, '');
  if (!path.startsWith('/') || root === '') {
    return { text: path, outside: false };
  }
  if (path.startsWith(root + '/')) {
    return { text: path.slice(root.length + 1), outside: false };
  }
  const parts = path.split('/').filter(Boolean);
  return { text: parts.slice(-2).join('/'), outside: true };
}

/* An absolute path in prose: it starts the text or follows a space, quote or bracket. */
const PROSE_PATH = /(^|[\s(`'"])(\/[^\s`'"()<>]+)/g;

/**
 * A path in a note as short as the diff headers name it: relative inside the worktree, else its
 * parent folder and name after an ellipsis. A path of three parts or fewer stays whole.
 */
export function shortPath(path: string, workspace: string | undefined): string {
  const shown = displayPath(path, workspace);
  if (!shown.outside && shown.text !== path) {
    return shown.text;
  }
  const parts = path.split('/').filter(Boolean);
  return parts.length > 3 ? `…/${parts.slice(-2).join('/')}` : path;
}

/** The sentence cut into prose and absolute paths, a trailing stop kept with the prose. */
export function pathPieces(text: string): { text: string; path: boolean }[] {
  const out: { text: string; path: boolean }[] = [];
  let at = 0;
  for (const match of text.matchAll(PROSE_PATH)) {
    const raw = match[2];
    const tail = /[.,;:!?]+$/.exec(raw)?.[0] ?? '';
    const path = tail ? raw.slice(0, -tail.length) : raw;
    if (!path.includes('/', 1)) {
      continue;
    }
    const start = (match.index ?? 0) + match[1].length;
    if (start > at) {
      out.push({ text: text.slice(at, start), path: false });
    }
    out.push({ text: path, path: true });
    at = start + path.length;
  }
  if (at < text.length) {
    out.push({ text: text.slice(at), path: false });
  }
  return out;
}

/** Every absolute path in a sentence, shortened by `shortPath`. */
export function shortenPaths(text: string, workspace: string | undefined): string {
  return pathPieces(text)
    .map((piece) => (piece.path ? shortPath(piece.text, workspace) : piece.text))
    .join('');
}
