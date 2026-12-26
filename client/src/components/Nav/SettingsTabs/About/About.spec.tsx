import React from 'react';
import userEvent from '@testing-library/user-event';
import { Constants } from 'librechat-data-provider';
import { act, render, screen } from '@testing-library/react';
import type { TStartupConfig } from 'librechat-data-provider';
import About from './About';

const mockCopy = jest.fn<boolean, unknown[]>();
jest.mock('copy-to-clipboard', () => ({
  __esModule: true,
  default: (...args: unknown[]) => mockCopy(...args),
}));

const mockUseGetStartupConfig = jest.fn();
jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => mockUseGetStartupConfig(),
}));

let mockTechnical = true;
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useRoleCan: () => mockTechnical,
}));

const mockClientBuild = {
  commit: null as string | null,
  commitShort: null as string | null,
  branch: null as string | null,
  buildDate: null as string | null,
};
jest.mock('~/lib/pwa/clientBuild', () => ({
  get clientBuildInfo() {
    return mockClientBuild;
  },
}));

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useLocalize: () => (key: string) => key,
}));

const populatedBuildInfo: NonNullable<TStartupConfig['buildInfo']> = {
  commit: 'abcdef1234567890abcdef1234567890abcdef12',
  commitShort: 'abcdef1',
  branch: 'dev',
  buildDate: '2026-04-20T12:00:00Z',
};

beforeEach(() => {
  mockTechnical = true;
  mockCopy.mockReset();
  mockCopy.mockReturnValue(true);
  mockUseGetStartupConfig.mockReturnValue({ data: { buildInfo: populatedBuildInfo } });
  mockClientBuild.commit = '1111111111111111111111111111111111111111';
  mockClientBuild.commitShort = '1111111';
  mockClientBuild.branch = 'main';
  mockClientBuild.buildDate = '2026-04-01T00:00:00Z';
});

describe('About', () => {
  it('shows a role without technical details the version only: no build, no diagnostics', () => {
    mockTechnical = false;
    render(<About />);
    expect(screen.getByText(Constants.VERSION as string)).toBeInTheDocument();
    expect(screen.queryByText('abcdef1')).toBeNull();
    expect(screen.queryByText('dev')).toBeNull();
    expect(screen.queryByText('com_nav_about_diagnostics_copy')).toBeNull();
  });

  describe('rendering', () => {
    it('renders version, commit (short), branch, and build date when buildInfo is populated', () => {
      render(<About />);

      expect(screen.getByText(Constants.VERSION as string)).toBeInTheDocument();
      expect(screen.getByText('abcdef1')).toBeInTheDocument();
      expect(screen.getByText('dev')).toBeInTheDocument();
      expect(screen.getByText('2026-04-20 12:00:00 UTC')).toBeInTheDocument();
    });

    it('renders em-dash placeholders when buildInfo is missing', () => {
      mockUseGetStartupConfig.mockReturnValue({ data: {} });
      render(<About />);

      // version still populated from Constants.VERSION; the other three rows fall back to placeholder
      const placeholders = screen.getAllByText('—');
      expect(placeholders.length).toBeGreaterThanOrEqual(3);
    });

    it('renders em-dash placeholders when startupConfig is undefined (initial load)', () => {
      mockUseGetStartupConfig.mockReturnValue({ data: undefined });
      render(<About />);

      const placeholders = screen.getAllByText('—');
      expect(placeholders.length).toBeGreaterThanOrEqual(3);
    });

    it('shows the raw string when buildDate is not a valid ISO', () => {
      mockUseGetStartupConfig.mockReturnValue({
        data: { buildInfo: { ...populatedBuildInfo, buildDate: 'not-a-date' } },
      });
      render(<About />);
      expect(screen.getByText('not-a-date')).toBeInTheDocument();
    });
  });

  describe('copy diagnostics', () => {
    it('writes a preformatted diagnostics blob to the clipboard on click', async () => {
      const user = userEvent.setup();
      render(<About />);

      await user.click(screen.getByRole('button', { name: /com_nav_about_diagnostics_copy/i }));

      expect(mockCopy).toHaveBeenCalledTimes(1);
      const [blob, options] = mockCopy.mock.calls[0] as [string, { format: string }];
      expect(options).toEqual({ format: 'text/plain' });
      expect(blob).toContain(`LibreChat version: ${Constants.VERSION}`);
      expect(blob).toContain(`Commit: ${populatedBuildInfo.commit}`);
      expect(blob).toContain(`Branch: ${populatedBuildInfo.branch}`);
      expect(blob).toContain('Build date: 2026-04-20 12:00:00 UTC');
      expect(blob).toContain('User agent: ');
    });

    it('writes em-dash placeholders into the blob when buildInfo is missing', async () => {
      mockUseGetStartupConfig.mockReturnValue({ data: {} });
      const user = userEvent.setup();
      render(<About />);

      await user.click(screen.getByRole('button', { name: /com_nav_about_diagnostics_copy/i }));

      const [blob] = mockCopy.mock.calls[0] as [string];
      expect(blob).toContain('Commit: —');
      expect(blob).toContain('Branch: —');
      expect(blob).toContain('Build date: —');
    });

    it('does not flip to "Copied" when copy-to-clipboard reports failure', async () => {
      mockCopy.mockReturnValue(false);
      const user = userEvent.setup();
      render(<About />);

      await user.click(screen.getByRole('button', { name: /com_nav_about_diagnostics_copy/i }));

      expect(
        screen.getByRole('button', { name: /com_nav_about_diagnostics_copy/i }),
      ).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /com_ui_copied/i })).not.toBeInTheDocument();
      expect(screen.getByRole('status').textContent).toBe('');
    });

    it('toggles the button label to "Copied" after click and resets after the timer', async () => {
      jest.useFakeTimers();
      try {
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        render(<About />);

        await user.click(screen.getByRole('button', { name: /com_nav_about_diagnostics_copy/i }));
        expect(screen.getByRole('button', { name: /com_ui_copied/i })).toBeInTheDocument();

        act(() => {
          jest.advanceTimersByTime(2000);
        });
        expect(
          screen.getByRole('button', { name: /com_nav_about_diagnostics_copy/i }),
        ).toBeInTheDocument();
      } finally {
        jest.useRealTimers();
      }
    });

    it('clears the pending reset timer on unmount (no state update on unmounted component)', async () => {
      jest.useFakeTimers();
      const clearSpy = jest.spyOn(globalThis, 'clearTimeout');
      try {
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        const { unmount } = render(<About />);
        await user.click(screen.getByRole('button', { name: /com_nav_about_diagnostics_copy/i }));
        clearSpy.mockClear();
        unmount();
        expect(clearSpy).toHaveBeenCalled();
      } finally {
        clearSpy.mockRestore();
        jest.useRealTimers();
      }
    });
  });

  describe('the client bundle answering for itself', () => {
    it("shows the commit this page was built from, not the server's", () => {
      render(<About />);

      expect(screen.getByText('1111111')).toBeInTheDocument();
      expect(screen.getByText('abcdef1')).toBeInTheDocument();
    });

    it('marks the page as behind the server when the two builds differ', () => {
      render(<About />);

      expect(screen.getByText(/com_nav_about_client_stale/i)).toBeInTheDocument();
    });

    it("does not mark the page stale when it runs the server's build", () => {
      mockClientBuild.commit = populatedBuildInfo.commit ?? null;
      mockClientBuild.commitShort = populatedBuildInfo.commitShort ?? null;
      render(<About />);

      expect(screen.queryByText(/com_nav_about_client_stale/i)).not.toBeInTheDocument();
    });

    it('puts the client build in the copied diagnostics blob', async () => {
      const user = userEvent.setup();
      render(<About />);

      await user.click(screen.getByRole('button', { name: /com_nav_about_diagnostics_copy/i }));

      const [blob] = mockCopy.mock.calls[0] as [string];
      expect(blob).toContain('Client commit: 1111111111111111111111111111111111111111');
      expect(blob).toContain(`Commit: ${populatedBuildInfo.commit}`);
    });

    it('reports an unknown client build when the page carries none', () => {
      mockClientBuild.commit = null;
      mockClientBuild.commitShort = null;
      render(<About />);

      expect(screen.queryByText(/com_nav_about_client_stale/i)).not.toBeInTheDocument();
    });
  });

  describe('status live region', () => {
    it('announces the copied state via a dedicated sr-only live region', async () => {
      const user = userEvent.setup();
      render(<About />);

      const status = screen.getByRole('status');
      expect(status.textContent).toBe('');

      await user.click(screen.getByRole('button', { name: /com_nav_about_diagnostics_copy/i }));
      expect(status.textContent).toMatch(/com_ui_copied/);
    });
  });

  describe('Android app', () => {
    it('hides the link when the server has no app to hand out', () => {
      render(<About />);
      expect(screen.queryByTestId('about-android-app')).not.toBeInTheDocument();

      mockUseGetStartupConfig.mockReturnValue({ data: { androidApp: false } });
      render(<About />);
      expect(screen.queryByTestId('about-android-app')).not.toBeInTheDocument();
    });

    it('links to the download page when the server has the app', () => {
      mockUseGetStartupConfig.mockReturnValue({
        data: { buildInfo: populatedBuildInfo, androidApp: true },
      });
      render(<About />);
      const link = screen.getByRole('link', { name: 'com_nav_about_android_app' });
      expect(link).toHaveAttribute('href', '/download/android');
    });

    describe('inside the app', () => {
      afterEach(() => {
        delete (window as unknown as { __letichat?: unknown }).__letichat;
      });

      it('shows the installed version and checks for an update instead of the link', async () => {
        const checkUpdate = jest.fn().mockResolvedValue({ available: true, versionName: '0.3.0' });
        (window as unknown as { __letichat: unknown }).__letichat = {
          version: '0.2.0',
          checkUpdate,
        };
        mockUseGetStartupConfig.mockReturnValue({
          data: { buildInfo: populatedBuildInfo, androidApp: true },
        });
        render(<About />);
        expect(screen.queryByTestId('about-android-app')).not.toBeInTheDocument();
        expect(screen.getByTestId('about-android-installed')).toHaveTextContent(
          'com_nav_about_android_installed',
        );
        await userEvent.click(screen.getByTestId('about-android-check'));
        expect(checkUpdate).toHaveBeenCalledTimes(1);
        expect(await screen.findByText('com_nav_about_android_update_ready')).toBeInTheDocument();
      });

      it('says updates come by themselves when the app cannot be asked', () => {
        (window as unknown as { __letichat: unknown }).__letichat = { version: '0.2.0' };
        mockUseGetStartupConfig.mockReturnValue({ data: { androidApp: true } });
        render(<About />);
        expect(screen.queryByTestId('about-android-app')).not.toBeInTheDocument();
        expect(screen.queryByTestId('about-android-check')).not.toBeInTheDocument();
        expect(screen.getByText('com_nav_about_android_updates_auto')).toBeInTheDocument();
      });
    });
  });
});
