import { defineConfig } from '@playwright/test';

/* The TV screen against the built client with every endpoint mocked: three TV sizes, two themes. */
const PORT = Number(process.env.TV_PORT || 3488);

const sizes = [
  { name: '1080p', width: 1920, height: 1080 },
  { name: '720p', width: 1280, height: 720 },
  { name: '4k', width: 3840, height: 2160 },
];
const themes = ['dark', 'light'] as const;

export default defineConfig({
  testDir: './tv',
  outputDir: './tv/.results',
  timeout: 60_000,
  workers: Number(process.env.TV_WORKERS || 3),
  reporter: [
    ['list'],
    ['json', { outputFile: process.env.TV_REPORT || 'tv/.results/results.json' }],
  ],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    permissions: ['microphone'],
    launchOptions: {
      args: [
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
      ],
    },
  },
  webServer: {
    command: `node tv/serve.cjs ${PORT}`,
    url: `http://127.0.0.1:${PORT}/healthz`,
    reuseExistingServer: false,
  },
  projects: sizes.flatMap((size) =>
    themes.map((theme) => ({
      name: `${size.name}-${theme}`,
      use: {
        viewport: { width: size.width, height: size.height },
        colorScheme: theme,
        deviceScaleFactor: 1,
      },
    })),
  ),
});
