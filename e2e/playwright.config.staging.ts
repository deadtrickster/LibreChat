import { defineConfig, devices } from '@playwright/test';

/** Browser suite against a running staging stack (e2e/staging/run.sh). */
const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost:3380';
const reportDir = process.env.E2E_REPORT_DIR ?? 'e2e/staging-report';

export default defineConfig({
  testDir: 'specs/staging/',
  outputDir: `${reportDir}/results`,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  reporter: [
    ['list'],
    ['html', { outputFolder: `${reportDir}/html`, open: 'never' }],
    ['json', { outputFile: `${reportDir}/results.json` }],
  ],
  use: {
    baseURL,
    headless: true,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    video: 'off',
    viewport: { width: 1400, height: 900 },
    actionTimeout: 15_000,
    // Software WebGL for the STL viewer in headless chromium.
    launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  },
  expect: { timeout: 15_000 },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1400, height: 900 } },
    },
  ],
});
