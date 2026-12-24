import React from 'react';
import { cn } from '@librechat/client';
import { InfoIcon } from 'lucide-react';
import { CopyButton } from '@librechat/chat/components';
import type { CodeBarProps } from '~/common';
import useDownloadCode from '~/components/Messages/Content/useDownloadCode';
import DownloadButton from '~/components/Messages/Content/DownloadButton';
import useCopyCode from '~/components/Messages/Content/useCopyCode';
import RunCode, { CODE_BAR_TAP } from '~/components/Messages/Content/RunCode';
import cn from '~/utils/cn';

interface FloatingCodeBarProps extends CodeBarProps {
  isVisible: boolean;
}

const FloatingCodeBar: React.NamedExoticComponent<FloatingCodeBarProps> = React.memo(
  ({
    lang,
    error,
    codeRef,
    blockIndex,
    renderRun,
    isVisible,
    onWrap,
    isWrapped = false,
    plugin = null,
    allowExecution = true,
  }: FloatingCodeBarProps) => {
    const { isCopied, buttonRef, handleCopy } = useCopyCode(codeRef);
    const {
      isDownloaded,
      buttonRef: downloadButtonRef,
      handleDownload,
    } = useDownloadCode(codeRef, lang);

    return (
      <div
        className={cn(
          'text-text-secondary absolute inset-e-2 bottom-2 flex items-center gap-2 font-sans text-xs transition-opacity duration-150 max-md:gap-0',
          isVisible ? 'opacity-100' : 'pointer-events-none opacity-0',
        )}
      >
        {plugin === true ? (
          <InfoIcon className="text-text-secondary flex h-4 w-4 gap-2" />
        ) : (
          <>
            {allowExecution === true && (
              <RunCode
                lang={lang}
                codeRef={codeRef}
                blockIndex={blockIndex}
                iconOnly
                className={CODE_BAR_TAP}
              />
            )}
            {error !== true && (
              <DownloadButton
                ref={downloadButtonRef}
                isDownloaded={isDownloaded}
                iconOnly
                tabIndex={isVisible ? 0 : -1}
                onClick={handleDownload}
                className={CODE_BAR_TAP}
              />
            )}
            <CopyButton
              ref={buttonRef}
              isCopied={isCopied}
              iconOnly
              tabIndex={isVisible ? 0 : -1}
              onClick={handleCopy}
              className={CODE_BAR_TAP}
            />
          </>
        )}
      </div>
    );
  },
);

export default FloatingCodeBar;
