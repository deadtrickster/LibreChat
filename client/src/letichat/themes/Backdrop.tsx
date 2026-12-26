import { useEffect, useState } from 'react';
import { themeByDefinitionName } from './registry';
import { dataUri } from './motifs';

const readName = () =>
  typeof document === 'undefined' ? null : document.documentElement.getAttribute('data-theme');

/** The theme name the document root carries, following every swap. */
export function useDocumentThemeName(): string | null {
  const [name, setName] = useState(readName);
  useEffect(() => {
    const read = () => setName(readName());
    read();
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);
  return name;
}

/**
 * The welcome screen's pictures for a letichat look, beside the gap between the greeting and
 * the composer, where no text sits. Any other theme that asks for this backdrop keeps the plain surface it had.
 */
export default function LetichatBackdrop() {
  const look = themeByDefinitionName(useDocumentThemeName());
  if (!look || look.motifs.length === 0) {
    return null;
  }
  const [main, side] = look.motifs;
  return (
    <div
      aria-hidden="true"
      data-testid="letichat-backdrop"
      data-look={look.id}
      className="pointer-events-none absolute inset-0 overflow-hidden select-none [@media(max-height:480px)]:hidden"
    >
      <img
        src={dataUri(main)}
        alt=""
        draggable={false}
        className="absolute end-4 top-[44%] h-auto w-[clamp(4.5rem,14vw,9rem)] drop-shadow-sm md:top-[14%] dark:opacity-85"
      />
      {side && (
        <img
          src={dataUri(side)}
          alt=""
          draggable={false}
          className="absolute start-4 top-[50%] h-auto w-[clamp(2.5rem,7vw,4.5rem)] -rotate-12 drop-shadow-sm md:top-[20%] dark:opacity-85"
        />
      )}
    </div>
  );
}
