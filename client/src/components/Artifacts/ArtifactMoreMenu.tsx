import { useState } from 'react';
import { MenuButton } from '@ariakit/react';
import {
  Check,
  Copy,
  Download,
  Ellipsis,
  Maximize2,
  Minimize2,
  RefreshCw,
  Share2,
} from 'lucide-react';
import { Button, DropdownPopup } from '@librechat/client';
import type { Artifact, MenuItemProps } from '~/common';
import useArtifactDownload from '~/hooks/Artifacts/useArtifactDownload';
import { useLocalize } from '~/hooks';

/** Below this width the sheet header folds its secondary actions into one menu. */
export const ARTIFACT_HEADER_FOLD_PX = 400;

interface ArtifactMoreMenuProps {
  artifact: Artifact;
  portalElement?: HTMLElement | null;
  onRefresh?: () => void;
  onFullscreen?: () => void;
  isFullscreen: boolean;
  versions?: { current: number; total: number; onChange: (index: number) => void };
  onCopy: () => void;
  onShare?: () => void;
  download: boolean;
}

/**
 * The artifact header's secondary actions as one menu, for a sheet too narrow to show them as
 * icons beside the title.
 */
export default function ArtifactMoreMenu({
  artifact,
  portalElement,
  onRefresh,
  onFullscreen,
  isFullscreen,
  versions,
  onCopy,
  onShare,
  download,
}: ArtifactMoreMenuProps) {
  const localize = useLocalize();
  const [isOpen, setIsOpen] = useState(false);
  const { handleDownload } = useArtifactDownload(artifact);
  const icon = 'size-4';

  const items: MenuItemProps[] = [
    {
      id: 'refresh',
      label: localize('com_ui_refresh'),
      icon: <RefreshCw className={icon} aria-hidden="true" />,
      onClick: onRefresh,
      show: onRefresh != null,
    },
    {
      id: 'fullscreen',
      label: localize(isFullscreen ? 'com_ui_exit_full_screen' : 'com_ui_enter_full_screen'),
      icon: isFullscreen ? (
        <Minimize2 className={icon} aria-hidden="true" />
      ) : (
        <Maximize2 className={icon} aria-hidden="true" />
      ),
      onClick: onFullscreen,
      show: onFullscreen != null,
    },
    {
      id: 'copy',
      label: localize('com_ui_copy'),
      icon: <Copy className={icon} aria-hidden="true" />,
      onClick: onCopy,
    },
    {
      id: 'share',
      label: localize('com_ui_share'),
      icon: <Share2 className={icon} aria-hidden="true" />,
      onClick: onShare,
      show: onShare != null,
    },
    {
      id: 'download',
      label: localize('com_ui_download_artifact'),
      icon: <Download className={icon} aria-hidden="true" />,
      onClick: (event) => void handleDownload(event as React.MouseEvent<HTMLElement>),
      show: download,
    },
  ];
  if (versions != null && versions.total > 1) {
    items.push({ id: 'versions-sep', separate: true });
    for (let index = 0; index < versions.total; index++) {
      const selected = index === versions.current;
      items.push({
        id: `version-${index}`,
        label: localize('com_ui_version_var', { 0: String(index + 1) }),
        ariaChecked: selected,
        ariaRole: 'menuitemradio',
        icon: selected ? <Check className={icon} aria-hidden="true" /> : <span className={icon} />,
        onClick: () => versions.onChange(index),
      });
    }
  }

  return (
    <DropdownPopup
      menuId="artifact-more-menu"
      portal
      portalElement={portalElement}
      focusLoop
      unmountOnHide
      isOpen={isOpen}
      setIsOpen={setIsOpen}
      items={items}
      trigger={
        <Button
          size="icon"
          variant="ghost"
          className="h-10 w-10"
          asChild
          aria-label={localize('com_ui_more_options')}
          data-testid="artifact-more-menu"
        >
          <MenuButton>
            <Ellipsis className="size-4" aria-hidden="true" />
          </MenuButton>
        </Button>
      }
    />
  );
}
