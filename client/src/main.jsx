import './polyfills/storage';
import './polyfills/regeneratorRuntime';
import { createRoot } from 'react-dom/client';
import { initializeI18n } from './locales/i18n';
import App from './App';
import '@librechat/client/style.css';
import './style.css';
import './mobile.css';
import { ApiErrorBoundaryProvider } from './hooks/ApiErrorBoundaryContext';
import { clientBuildInfo } from './lib/pwa/clientBuild';
import { clearTTSCache } from './utils/ttscache';

/** Lets a console check, a bug report and the staging suite ask which build this page is. */
window.__LC_BUILD__ = clientBuildInfo;

/** Read-aloud audio lives in memory now; drop what earlier versions persisted to disk. */
void clearTTSCache();

const container = document.getElementById('root');
const root = createRoot(container);

async function bootstrap() {
  await initializeI18n();

  root.render(
    <ApiErrorBoundaryProvider>
      <App />
    </ApiErrorBoundaryProvider>,
  );
}

/** The routes load the signed-in shell on first visit; fetch it once the first page is idle, so
 *  signing in does not wait for it. */
function prefetchSignedInShell() {
  void import('./routes/Root').catch(() => undefined);
  void import('./routes/ChatRoute').catch(() => undefined);
}
window.addEventListener(
  'load',
  () => {
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(prefetchSignedInShell, { timeout: 2000 });
    } else {
      setTimeout(prefetchSignedInShell, 500);
    }
  },
  { once: true },
);

bootstrap().catch((error) => {
  console.error('[i18n] Failed to initialize before render', error);
  root.render(
    <ApiErrorBoundaryProvider>
      <App />
    </ApiErrorBoundaryProvider>,
  );
});
