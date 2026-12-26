import React from 'react';
import { InfoIcon } from 'lucide-react';
import { useLocalize } from '@librechat/client';
import type { ReactNode, RefObject } from 'react';
import useDownloadCode from './useDownloadCode';
import DownloadButton from './DownloadButton';
import useCopyCode from './useCopyCode';
import { NAV_CLEARANCE } from './rows';
import CopyButton from './CopyButton';
import WrapButton from './WrapButton';
import { classes } from './classes';
import LangIcon from './LangIcon';

/** A code bar's buttons on a phone: a 40px tap box around the same 18px icon, pulled back into
 *  the bar's height so the bar does not grow. The bar drops its gap there to keep the spacing. */
export const CODE_BAR_TAP = 'max-md:-my-[5px] max-md:size-10';

/** What a host's run button is told about the block it runs. */
export interface RunCodeProps {
  lang: string;
  /** The block's `<code>` element, read for its text when the button is pressed. */
  codeRef: RefObject<HTMLElement>;
  blockIndex?: number;
  /** The floating bar's button: the glyph without its label. */
  iconOnly?: boolean;
  /** Extra classes for the button, the phone tap box among them. */
  className?: string;
}

export interface CodeBarProps {
  lang: string;
  error?: boolean;
  plugin?: boolean | null;
  blockIndex?: number;
  allowExecution?: boolean;
  codeRef: RefObject<HTMLElement>;
  /** Whether long lines wrap. The bar offers the toggle only where `onWrap` is given. */
  isWrapped?: boolean;
  onWrap?: () => void;
  /** Draws the run button, for a host that can execute code. Without it the bar has none. */
  renderRun?: (props: RunCodeProps) => ReactNode;
}

const CodeBar: React.NamedExoticComponent<CodeBarProps> = React.memo(
  ({
    lang,
    error,
    codeRef,
    blockIndex,
    renderRun,
    onWrap,
    isWrapped = false,
    plugin = null,
    allowExecution = true,
  }: CodeBarProps) => {
    const localize = useLocalize();
    const { isCopied, handleCopy } = useCopyCode(codeRef);
    const { isDownloaded, handleDownload } = useDownloadCode(codeRef, lang);

    return (
      <div
        className={classes(
          'bg-surface-code text-text-secondary flex items-center justify-between px-1.5 py-1.5 font-sans text-xs',
          NAV_CLEARANCE.pad,
        )}
      >
        <span className="flex items-center gap-1.5 ps-1.5 text-xs font-medium">
          <LangIcon lang={lang} className="size-3.5" />
          {lang}
        </span>
        {plugin === true ? (
          <InfoIcon className="text-text-secondary ms-auto flex h-4 w-4 gap-2" />
        ) : (
          <div className="flex items-center justify-center gap-2 max-md:gap-0 print:hidden">
            {allowExecution === true && renderRun?.({ lang, codeRef, blockIndex, className: CODE_BAR_TAP })}
            {error !== true && (
              <>
                {onWrap && (
                  <WrapButton isWrapped={isWrapped} onClick={onWrap} className={CODE_BAR_TAP} />
                )}
                <DownloadButton
                  isDownloaded={isDownloaded}
                  iconOnly
                  onClick={handleDownload}
                  className={CODE_BAR_TAP}
                  label={localize('com_ui_download_code')}
                />
                <CopyButton
                  isCopied={isCopied}
                  iconOnly
                  onClick={handleCopy}
                  className={CODE_BAR_TAP}
                  label={localize('com_ui_copy_code')}
                />
              </>
            )}
          </div>
        )}
      </div>
    );
  },
);

export default CodeBar;
