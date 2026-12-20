import { memo, useMemo } from 'react';
import type { TAttachment, TFile, TAttachmentMetadata } from 'librechat-data-provider';
import type { AttachmentArtifact } from '@librechat/chat/react';
import type { ReactNode } from 'react';
import { fileToArtifact, isToolArtifactType, TOOL_ARTIFACT_TYPES } from '~/utils/artifacts';
import StlAttachmentCard from '~/components/Chat/Messages/Content/Stl/StlAttachmentCard';
import { artifactTypeForAttachment } from './attachmentTypes';
import ToolMermaidArtifact from './ToolMermaidArtifact';
import ToolArtifactCard from './ToolArtifactCard';
import { isStlFile } from '~/utils/stl';
import { useLocalize } from '~/hooks';

/** The viewer an uploaded file replaces the chip with, or null when it stays a chip. */
export function classifyUpload(file: Partial<TFile>): AttachmentArtifact | null {
  if (isStlFile(file)) {
    return { kind: 'stl' };
  }
  return null;
}

/** The viewer a tool-output file opens in, or null when the row should fall through. */
export function classifyAttachment(attachment: TAttachment): AttachmentArtifact | null {
  if (isStlFile(attachment as Partial<TFile>)) {
    return { kind: 'stl' };
  }
  const type = artifactTypeForAttachment(attachment);
  if (type == null) {
    return null;
  }
  if (type === TOOL_ARTIFACT_TYPES.MERMAID) {
    return { kind: 'mermaid' };
  }
  return { kind: 'panel', artifactType: type };
}

const PanelArtifact = memo(function PanelArtifact({
  attachment,
  artifactType,
}: {
  attachment: TAttachment;
  artifactType: string;
}) {
  const localize = useLocalize();
  const placeholder = localize('com_ui_artifact_preview_pending');
  const artifact = useMemo(() => {
    if (!isToolArtifactType(artifactType)) {
      return null;
    }
    return fileToArtifact(attachment as TFile & TAttachmentMetadata, {
      placeholder,
      preClassifiedType: artifactType,
    });
  }, [attachment, artifactType, placeholder]);
  if (artifact == null) {
    return null;
  }
  return <ToolArtifactCard attachment={attachment} artifact={artifact} />;
});

/** Draws the artifact card, mermaid viewer or 3D viewer the classifier named. */
export function renderAttachmentArtifact({
  attachment,
  artifact,
}: {
  attachment: TAttachment;
  artifact: AttachmentArtifact;
}): ReactNode {
  if (artifact.kind === 'mermaid') {
    const file = attachment as TFile & TAttachmentMetadata;
    if (!file.text) {
      return null;
    }
    return <ToolMermaidArtifact attachment={attachment} text={file.text} />;
  }
  if (artifact.kind === 'stl') {
    return <StlAttachmentCard attachment={attachment} />;
  }
  return <PanelArtifact attachment={attachment} artifactType={artifact.artifactType} />;
}
