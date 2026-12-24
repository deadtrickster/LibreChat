import { Suspense, useMemo, useRef } from 'react';
import { Spinner } from '@librechat/client';
import * as Tabs from '@radix-ui/react-tabs';
import type { SandpackPreviewRef } from '@codesandbox/sandpack-react/unstyled';
import type { editor } from 'monaco-editor';
import type { ProcessedMermaidSvg } from '~/utils/diagram/export';
import { MermaidRenderer } from '~/components/Messages/Content/Mermaid/Mermaid';
import { MERMAID_ARTIFACT_TYPE, type Artifact } from '~/common/artifacts';
import DrawioCard from '~/components/Messages/Content/Drawio/DrawioCard';
import { useArtifactCode } from '~/Providers/EditorContext';
import { normalizeArtifactType } from '~/utils/artifacts';
import { ArtifactCodeEditor } from './ArtifactCodeEditor';
import { DRAWIO_ARTIFACT_TYPE } from '~/utils/drawio';
import { lazyWithRecovery } from '~/lib/assets/lazy';
import MarkdownLite from '~/components/Chat/Messages/Content/MarkdownLite';
import TextSelectionSurface from '~/selection/TextSelectionSurface';
import { useArtifactsContext } from '~/Providers';
import { useLocalize } from '~/hooks';

const SandboxArtifactTabs = lazyWithRecovery(() => import('./SandboxArtifactTabs'));

interface ArtifactTabsProps {
  artifact: Artifact;
  previewRef: React.MutableRefObject<SandpackPreviewRef>;
  isSharedConvo?: boolean;
  onMermaidExportReady?: (data: ProcessedMermaidSvg | null) => void;
}

/**
 * A draw.io artifact: the diagram itself on the preview tab, its XML on the
 * code tab where the panel's own editor save writes it back into the message.
 */
function DrawioArtifactTabs({ artifact, isSharedConvo }: Omit<ArtifactTabsProps, 'previewRef'>) {
  const editedCode = useArtifactCode(artifact.id);
  const monacoRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const content = editedCode ?? artifact.content ?? '';
  const isReadOnly = isSharedConvo === true || artifact.index == null;

  return (
    <div className="flex h-full w-full flex-col">
      <Tabs.Content
        value="code"
        id="artifacts-code"
        className="h-full w-full grow overflow-auto"
        tabIndex={-1}
      >
        <ArtifactCodeEditor artifact={artifact} monacoRef={monacoRef} readOnly={isReadOnly} />
      </Tabs.Content>

      <Tabs.Content
        value="preview"
        className="min-h-0 w-full flex-1 overflow-hidden p-4"
        tabIndex={-1}
      >
        <DrawioCard
          key={artifact.id}
          xml={content}
          title={artifact.title}
          editable={false}
          fillContainer
        />
      </Tabs.Content>
    </div>
  );
}

/** Text artifacts the panel draws itself, so the browser's selection reaches the text. */
const TEXT_ARTIFACT_TYPES = new Set(['text/markdown', 'text/plain']);

/** The longest artifact id a selection container holds. */
const MAX_CONTAINER_ID = 200;

/**
 * A markdown or plain-text artifact: drawn in this document rather than a sandbox frame, so a
 * paragraph can be selected and added to the prompt (S6). The code tab is the panel's editor.
 */
function TextArtifactTabs({ artifact, isSharedConvo }: Omit<ArtifactTabsProps, 'previewRef'>) {
  const localize = useLocalize();
  const editedCode = useArtifactCode(artifact.id);
  const monacoRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const { conversationId } = useArtifactsContext();
  const content = editedCode ?? artifact.content ?? '';
  const markdown = normalizeArtifactType(artifact.type ?? '') === 'text/markdown';
  const selectable = !isSharedConvo && artifact.id.length <= MAX_CONTAINER_ID;
  const container = useMemo(() => ({ artifact: artifact.id }), [artifact.id]);
  const body = markdown ? (
    <div className="markdown prose message-content light text-text-primary w-full max-w-none break-words">
      <MarkdownLite content={content} codeExecution={false} />
    </div>
  ) : (
    <pre className="text-text-primary font-mono text-sm break-words whitespace-pre-wrap">
      {content}
    </pre>
  );

  return (
    <div className="flex h-full w-full flex-col">
      <Tabs.Content
        value="code"
        id="artifacts-code"
        className="h-full w-full grow overflow-auto"
        tabIndex={-1}
      >
        <ArtifactCodeEditor
          artifact={artifact}
          monacoRef={monacoRef}
          readOnly={isSharedConvo === true}
        />
      </Tabs.Content>

      <Tabs.Content
        value="preview"
        className="bg-surface-primary min-h-0 w-full flex-1 overflow-auto px-4 py-3 select-text sm:px-6"
        tabIndex={-1}
        data-testid="artifact-text-preview"
      >
        {selectable ? (
          <TextSelectionSurface
            conversationId={conversationId}
            container={container}
            source={content}
            name={artifact.title || localize('com_ui_selection_artifact')}
          >
            {body}
          </TextSelectionSurface>
        ) : (
          body
        )}
      </Tabs.Content>
    </div>
  );
}

function LoadingArtifactTabs() {
  const localize = useLocalize();

  return (
    <div
      className="bg-surface-primary text-text-secondary flex h-full w-full items-center justify-center"
      role="status"
    >
      <Spinner className="size-5" aria-hidden="true" />
      <span className="sr-only">{localize('com_ui_loading')}</span>
    </div>
  );
}

function MermaidArtifactTabs({
  artifact,
  isSharedConvo,
  onMermaidExportReady,
}: Omit<ArtifactTabsProps, 'previewRef'>) {
  const localize = useLocalize();
  const editedCode = useArtifactCode(artifact.id);
  const monacoRef = useRef<editor.IStandaloneCodeEditor | null>(null);

  /* The buffer belongs to whichever artifact last wrote it: a freshly keyed
   * renderer must not show (or export) the diagram we navigated away from,
   * while a pane that remounted for another host keeps its unsaved text and a
   * displaced copy is just as much this artifact's own. */
  const content = editedCode ?? artifact.content ?? '';
  const isReadOnly = isSharedConvo === true || artifact.index == null;

  return (
    <div className="flex h-full w-full flex-col">
      <Tabs.Content
        value="code"
        id="artifacts-code"
        className="h-full w-full grow overflow-auto"
        tabIndex={-1}
      >
        <ArtifactCodeEditor artifact={artifact} monacoRef={monacoRef} readOnly={isReadOnly} />
      </Tabs.Content>

      <Tabs.Content
        value="preview"
        className="min-h-0 w-full flex-1 overflow-hidden p-4"
        tabIndex={-1}
      >
        {/* Keyed by artifact so switching between two diagrams cannot carry the
            previous render, its dimensions, or its export payload across the
            boundary while the new source debounces. */}
        <MermaidRenderer
          key={artifact.id}
          exportFilename={artifact.title ?? localize('com_ui_mermaid_diagram')}
          fillContainer
          onExportReady={onMermaidExportReady}
          showExpandButton={false}
          showHeader={false}
        >
          {content}
        </MermaidRenderer>
      </Tabs.Content>
    </div>
  );
}

export default function ArtifactTabs(props: ArtifactTabsProps) {
  if (normalizeArtifactType(props.artifact.type ?? '') === MERMAID_ARTIFACT_TYPE) {
    return (
      <MermaidArtifactTabs
        artifact={props.artifact}
        isSharedConvo={props.isSharedConvo}
        onMermaidExportReady={props.onMermaidExportReady}
      />
    );
  }

  if (normalizeArtifactType(props.artifact.type ?? '') === DRAWIO_ARTIFACT_TYPE) {
    return <DrawioArtifactTabs artifact={props.artifact} isSharedConvo={props.isSharedConvo} />;
  }

  if (TEXT_ARTIFACT_TYPES.has(normalizeArtifactType(props.artifact.type ?? ''))) {
    return <TextArtifactTabs artifact={props.artifact} isSharedConvo={props.isSharedConvo} />;
  }

  return (
    <Suspense fallback={<LoadingArtifactTabs />}>
      <SandboxArtifactTabs {...props} />
    </Suspense>
  );
}
