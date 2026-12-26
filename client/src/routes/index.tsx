import { createBrowserRouter, Navigate, Outlet } from 'react-router-dom';
import {
  Login,
  VerifyEmail,
  Registration,
  ResetPassword,
  TwoFactorScreen,
  TwoFactorSetupScreen,
  RequestPasswordReset,
} from '~/components/Auth';
import { OAuthSuccess, OAuthError } from '~/components/OAuth';
import { AuthContextProvider } from '~/hooks/AuthContext';
import { ToolLabelTitlesProvider } from '~/Providers/ToolLabelTitlesContext';
import { ToolPhraseProvider } from '~/Providers/ToolPhraseContext';
import { importWithRecovery } from '~/lib/assets/lazy';
import { RoleCapability } from 'librechat-data-provider';
import RoleRoute from '~/components/Roles/RoleRoute';
import RouteErrorBoundary from './RouteErrorBoundary';
import ChannelLinkRoute from './ChannelLinkRoute';
import StartupLayout from './Layouts/Startup';
import { codeSetupRoute } from './CodeSetup';
import LoginLayout from './Layouts/Login';
import dashboardRoutes from './Dashboard';
import WithRum from '~/lib/rum/WithRum';
import ShareEntry from './ShareEntry';

const AuthLayout = () => (
  <AuthContextProvider>
    <WithRum>
      <ToolLabelTitlesProvider>
        <ToolPhraseProvider>
          <Outlet />
        </ToolPhraseProvider>
      </ToolLabelTitlesProvider>
    </WithRum>
  </AuthContextProvider>
);

const loadInlinePromptsView = () =>
  importWithRecovery(() => import('~/components/Prompts/layouts/InlinePromptsView')).then((m) => ({
    Component: m.default,
  }));

const loadSkillsView = () =>
  importWithRecovery(() => import('~/components/Skills/layouts/SkillsView')).then((m) => ({
    Component: m.default,
  }));

const loadInsightsView = () =>
  importWithRecovery(() => import('~/components/Insights')).then((m) => ({
    Component: m.default,
  }));

const loadMindMapView = () =>
  importWithRecovery(() => import('~/components/MindMap')).then((m) => ({
    Component: m.default,
  }));

const loadLibraryView = () =>
  importWithRecovery(() => import('~/components/Library')).then((m) => ({
    Component: m.default,
  }));

const loadBoardsPage = () =>
  importWithRecovery(() => import('~/components/Letibot/Boards/Page')).then((m) => ({
    Component: m.default,
  }));

const loadProjectsView = () =>
  importWithRecovery(() => import('~/components/Projects')).then((m) => ({
    Component: m.ProjectsView,
  }));

const loadProjectWorkspace = () =>
  importWithRecovery(() => import('~/components/Projects')).then((m) => ({
    Component: m.ProjectWorkspace,
  }));

/** These render messages (search results and reviewed conversations) or the agent marketplace,
 *  none of which a fresh chat shows, so they load when first visited; `ShareEntry` does the
 *  same for shared links. */
const loadResponseReview = () =>
  importWithRecovery(() => import('./ResponseReviewRoute')).then((m) => ({
    Component: m.default,
  }));

const loadContacts = () =>
  importWithRecovery(() => import('~/components/Social/ContactsView')).then((m) => ({
    Component: m.default,
  }));

const loadSearch = () =>
  importWithRecovery(() => import('./Search')).then((m) => ({ Component: m.default }));

/** The signed-in shell and the chat page load on first visit, so the sign-in pages download
 *  only what they render. */
const loadRoot = () =>
  importWithRecovery(() => import('./Root')).then((m) => ({ Component: m.default }));

const loadChatRoute = () =>
  importWithRecovery(() => import('./ChatRoute')).then((m) => ({ Component: m.default }));

const loadMarketplace = () =>
  importWithRecovery(() => import('./Marketplace')).then((m) => ({ Component: m.default }));

/** Sign-in by code: the TV's page and the phone's confirm page, outside the signed-in shell. */
const loadDeviceLogin = () =>
  importWithRecovery(() => import('~/components/Auth/DeviceLogin')).then((m) => ({
    Component: m.DeviceLoginScreen,
  }));

const loadActivate = () =>
  importWithRecovery(() => import('~/components/Auth/DeviceLogin')).then((m) => ({
    Component: m.ActivateScreen,
  }));

/** The quick voice sheet the Android app opens over other apps; no sidebar, no chat shell. */
const loadVoiceSheet = () =>
  importWithRecovery(() => import('~/components/Assistant/VoiceSheet')).then((m) => ({
    Component: m.default,
  }));

/** The living-room TV screen: its own sign-in by code, so it sits outside `AuthLayout`. */
const loadTv = () =>
  importWithRecovery(() => import('~/tv')).then((m) => ({ Component: m.default }));

const baseEl = document.querySelector('base');
const baseHref = baseEl?.getAttribute('href') || '/';

export const router = createBrowserRouter(
  [
    {
      path: 'responses/:responseId/review',
      lazy: loadResponseReview,
      errorElement: <RouteErrorBoundary />,
    },
    {
      path: 'channels/link',
      element: <ChannelLinkRoute />,
      errorElement: <RouteErrorBoundary />,
    },
    {
      path: 'device-login',
      lazy: loadDeviceLogin,
      errorElement: <RouteErrorBoundary />,
    },
    {
      path: 'activate',
      lazy: loadActivate,
      errorElement: <RouteErrorBoundary />,
    },
    {
      path: 'tv/*',
      lazy: loadTv,
      errorElement: <RouteErrorBoundary />,
    },
    {
      path: 'share/:shareId',
      element: <ShareEntry />,
      errorElement: <RouteErrorBoundary />,
    },
    {
      path: 'oauth',
      errorElement: <RouteErrorBoundary />,
      children: [
        {
          path: 'success',
          element: <OAuthSuccess />,
        },
        {
          path: 'error',
          element: <OAuthError />,
        },
      ],
    },
    {
      path: '/',
      element: <StartupLayout />,
      errorElement: <RouteErrorBoundary />,
      children: [
        {
          path: 'register',
          element: <Registration />,
        },
        {
          path: 'forgot-password',
          element: <RequestPasswordReset />,
        },
        {
          path: 'reset-password',
          element: <ResetPassword />,
        },
      ],
    },
    {
      path: 'verify',
      element: <VerifyEmail />,
      errorElement: <RouteErrorBoundary />,
    },
    {
      element: <AuthLayout />,
      errorElement: <RouteErrorBoundary />,
      children: [
        {
          errorElement: <RouteErrorBoundary />,
          children: [
            {
              path: '/',
              element: <LoginLayout />,
              children: [
                {
                  path: 'login',
                  element: <Login />,
                },
                {
                  path: 'login/2fa',
                  element: <TwoFactorScreen />,
                },
                {
                  path: 'login/2fa/setup',
                  element: <TwoFactorSetupScreen />,
                },
              ],
            },
            dashboardRoutes,
            codeSetupRoute,
            { path: 'voice', lazy: loadVoiceSheet },
            {
              path: '/',
              lazy: loadRoot,
              children: [
                {
                  index: true,
                  element: <Navigate to="/c/new" replace={true} />,
                },
                {
                  path: 'c/:conversationId?',
                  lazy: loadChatRoute,
                },
                {
                  path: 'search',
                  lazy: loadSearch,
                },
                {
                  path: 'prompts',
                  element: <Navigate to="/c/new" replace={true} />,
                },
                {
                  /** Prompts are created from a dialog, so there is no "new" page to land on */
                  path: 'prompts/new',
                  element: <Navigate to="/c/new" replace={true} />,
                },
                {
                  element: <RoleRoute capability={RoleCapability.prompts} />,
                  children: [
                    {
                      path: 'prompts/:promptId',
                      lazy: loadInlinePromptsView,
                    },
                  ],
                },
                {
                  element: <RoleRoute capability={RoleCapability.skills} />,
                  children: [
                    {
                      path: 'skills',
                      lazy: loadSkillsView,
                    },
                    {
                      path: 'skills/new',
                      lazy: loadSkillsView,
                    },
                    {
                      path: 'skills/:skillId',
                      lazy: loadSkillsView,
                    },
                    {
                      path: 'skills/:skillId/edit',
                      lazy: loadSkillsView,
                    },
                  ],
                },
                {
                  path: 'insights',
                  lazy: loadInsightsView,
                },
                {
                  element: <RoleRoute capability={RoleCapability.mindMap} />,
                  children: [
                    {
                      path: 'mindmap',
                      lazy: loadMindMapView,
                    },
                  ],
                },
                {
                  path: 'library',
                  lazy: loadLibraryView,
                },
                {
                  element: <RoleRoute capability={RoleCapability.letibot} />,
                  children: [
                    {
                      path: 'boards',
                      lazy: loadBoardsPage,
                    },
                  ],
                },
                {
                  element: <RoleRoute capability={RoleCapability.projects} />,
                  children: [
                    {
                      path: 'projects',
                      lazy: loadProjectsView,
                    },
                    {
                      path: 'projects/:projectId',
                      lazy: loadProjectWorkspace,
                    },
                  ],
                },
                {
                  path: 'contacts',
                  lazy: loadContacts,
                },
                {
                  path: 'agents',
                  lazy: loadMarketplace,
                },
                {
                  path: 'agents/:category',
                  lazy: loadMarketplace,
                },
              ],
            },
          ],
        },
      ],
    },
  ],
  { basename: baseHref },
);
