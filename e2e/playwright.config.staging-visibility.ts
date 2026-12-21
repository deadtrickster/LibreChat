import { defineConfig, devices } from '@playwright/test';

/**
 * A staging stack started with e2e/staging/up.sh: the model menu and marketplace specs.
 * baseURL from E2E_BASE_URL, report under E2E_REPORT_DIR. Run every spec in specs/staging/,
 * or pass agents-visibility.spec.ts on the command line.
 */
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
  },
  expect: { timeout: 15_000 },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1400, height: 900 } } },
  ],
});
