/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_ENABLE_LOGGER: string;
  readonly VITE_LOGGER_FILTER: string;
  readonly VITE_FLAT_THREAD: string;
  // Add other env variables here
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

interface Window {
  /** The build this page was bundled from, published by `main.jsx` for a console check and the
   *  staging suite. */
  __LC_BUILD__?: {
    commit: string | null;
    commitShort: string | null;
    branch: string | null;
    buildDate: string | null;
  };
}
