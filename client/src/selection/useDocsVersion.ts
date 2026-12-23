import { useEffect, useState } from 'react';
import { onDocs } from './registry';

/** Re-renders when a surface loads a new version of any content. */
export default function useDocsVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => onDocs(() => setVersion((v) => v + 1)), []);
  return version;
}
