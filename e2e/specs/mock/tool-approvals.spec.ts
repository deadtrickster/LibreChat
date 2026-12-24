import { expect, test } from '@playwright/test';
import type { Locator, Page, Route } from '@playwright/test';
import type { ApprovalResumeResponse } from './approvals.helpers';
import {
  APPROVAL_ERROR,
  APPROVAL_REASON,
  APPROVAL_EXPIRED,
  APPROVAL_PROMPT_MARKER,
  BATCH_APPROVAL_PROMPT_MARKER,
  REWRITTEN_APPROVAL_PROMPT_MARKER,
  RESTRICTED_APPROVAL_PROMPT_MARKER,
  uniqueLabel,
  cardDock,
  cardChoice,
  approvalPanel,
  isResumeRequest,
  openApprovalLines,
  expectNoOpenApproval,
  clearApprovalInvocations,
  startApproval,
  submitAndCapture,
  createAndSelectApprovalAgent,
  expectApprovalInvocationCount,
  expectCompletedApprovalToolOutput,
} from './approvals.helpers';
import { NEW_CHAT_PATH, getAccessToken, messagesView, requestJson, sendMessage } from './helpers';
import { cleanupAgent } from './agents.helpers';
import { unroute } from './fixtures';

const choices = (panel: Locator) => panel.locator('[data-testid^="card-choice-"]');

async function expectTurnFinished(page: Page) {
  await expect(
    messagesView(page)
      .getByText(/^E2E approval outcomes:/)
      .last(),
  ).toBeVisible({ timeout: 30000 });
}

test.describe('tool approvals', () => {
  test('approves a paused tool with its original arguments', async ({ page }) => {
    test.setTimeout(120000);
    const label = uniqueLabel();
    const toolCallId = `call_e2e_approval_${label}`;
    const originalValue = `original-${label}`;
    let agentId: string | undefined;
    clearApprovalInvocations(originalValue);

    try {
      agentId = await createAndSelectApprovalAgent(page);
      const panel = await startApproval(page, label);

      await expect(choices(panel)).toHaveText(['1. Approve', '2. Reject', '3. Edit']);
      await expect(panel.getByTestId('card-reply-input')).toBeVisible();
      await expect(panel.getByTestId('card-body')).toContainText(originalValue);

      const conversationId = new URL(page.url()).pathname.replace('/c/', '');
      const { body, response } = await submitAndCapture(page, cardChoice(panel, 'Approve'));
      expect(body.actionId).toBeTruthy();
      expect(body.agent_id).toBe(agentId);
      expect(body.conversationId).toBe(conversationId);
      expect(body.endpoint).toBe('agents');
      expect(body.decisions).toEqual([
        expect.objectContaining({
          decision: 'approve',
          tool_call_id: toolCallId,
        }),
      ]);
      await expect(response.json() as Promise<ApprovalResumeResponse>).resolves.toEqual(
        expect.objectContaining({
          conversationId,
          status: 'resuming',
          streamId: conversationId,
        }),
      );

      await expectCompletedApprovalToolOutput(
        page,
        toolCallId,
        `E2E approval probe executed: ${originalValue}`,
      );
      await expectApprovalInvocationCount(originalValue, 1);
      await expectNoOpenApproval(page);
    } finally {
      clearApprovalInvocations(originalValue);
      await cleanupAgent(page, agentId);
    }
  });

  test('rejects without executing the tool', async ({ page }) => {
    test.setTimeout(120000);
    const label = uniqueLabel();
    const toolCallId = `call_e2e_approval_${label}`;
    const originalValue = `original-${label}`;
    let agentId: string | undefined;
    clearApprovalInvocations(originalValue);

    try {
      agentId = await createAndSelectApprovalAgent(page);
      const panel = await startApproval(page, label);

      const { body } = await submitAndCapture(page, cardChoice(panel, 'Reject'));
      expect(body.decisions).toEqual([
        expect.objectContaining({ decision: 'reject', tool_call_id: toolCallId }),
      ]);

      await expectTurnFinished(page);
      await expectApprovalInvocationCount(originalValue, 0);
      await expectNoOpenApproval(page);
    } finally {
      clearApprovalInvocations(originalValue);
      await cleanupAgent(page, agentId);
    }
  });

  test('requires edited arguments to be a JSON object and executes only the edit', async ({
    page,
  }) => {
    test.setTimeout(120000);
    const label = uniqueLabel();
    const toolCallId = `call_e2e_approval_${label}`;
    const originalValue = `original-${label}`;
    const editedValue = `edited-${label}`;
    let agentId: string | undefined;
    clearApprovalInvocations(originalValue, editedValue);

    try {
      agentId = await createAndSelectApprovalAgent(page);
      const panel = await startApproval(page, label);

      await cardChoice(panel, 'Edit').click();
      const editor = panel.getByTestId('card-edit-input');
      const send = panel.getByTestId('card-edit-send');
      await expect(editor).toHaveValue(new RegExp(`original-${label}`));

      for (const invalid of ['{', 'null', '[]', '"text"']) {
        await editor.fill(invalid);
        await expect(panel.getByTestId('card-edit-invalid')).toHaveText('Invalid JSON');
        await expect(send).toBeDisabled();
      }

      await editor.fill(JSON.stringify({ value: editedValue }));
      await expect(panel.getByTestId('card-edit-invalid')).toHaveCount(0);
      await expect(send).toBeEnabled();

      const { body } = await submitAndCapture(page, send);
      expect(body.decisions).toEqual([
        expect.objectContaining({
          decision: 'edit',
          editedArguments: { value: editedValue },
          tool_call_id: toolCallId,
        }),
      ]);

      await expectCompletedApprovalToolOutput(
        page,
        toolCallId,
        `E2E approval probe executed: ${editedValue}`,
      );
      await expectApprovalInvocationCount(editedValue, 1);
      await expectApprovalInvocationCount(originalValue, 0);
    } finally {
      clearApprovalInvocations(originalValue, editedValue);
      await cleanupAgent(page, agentId);
    }
  });

  test('requires a nonblank substitute response and skips tool execution @scenario:respond-reloads', async ({
    page,
  }) => {
    test.setTimeout(120000);
    const label = uniqueLabel();
    const toolCallId = `call_e2e_approval_${label}`;
    const originalValue = `original-${label}`;
    const responseText = `manual result ${label}`;
    let agentId: string | undefined;
    clearApprovalInvocations(originalValue);

    try {
      agentId = await createAndSelectApprovalAgent(page);
      const panel = await startApproval(page, label);
      const responseInput = panel.getByTestId('card-reply-input');
      const send = panel.getByTestId('card-reply-send');

      await responseInput.fill('   ');
      await expect(send).toBeDisabled();
      await responseInput.fill(`  ${responseText}  `);
      await expect(send).toBeEnabled();

      const { body } = await submitAndCapture(page, send);
      expect(body.decisions).toEqual([
        expect.objectContaining({
          decision: 'respond',
          responseText,
          tool_call_id: toolCallId,
        }),
      ]);

      await expectCompletedApprovalToolOutput(page, toolCallId, responseText);
      await expectSavedApproval(page, body.conversationId!, toolCallId, { decision: 'respond' });
      await expectApprovalInvocationCount(originalValue, 0);
    } finally {
      clearApprovalInvocations(originalValue);
      await cleanupAgent(page, agentId);
    }
  });

  test('honors a hook-restricted decision set', async ({ page }) => {
    test.setTimeout(120000);
    const label = uniqueLabel();
    const toolCallId = `call_e2e_approval_${label}`;
    const originalValue = `original-${label}`;
    let agentId: string | undefined;
    clearApprovalInvocations(originalValue);

    try {
      agentId = await createAndSelectApprovalAgent(page);
      const panel = await startApproval(
        page,
        label,
        RESTRICTED_APPROVAL_PROMPT_MARKER,
        APPROVAL_REASON,
      );

      await expect(choices(panel)).toHaveText(['1. Approve', '2. Reject']);
      await expect(panel.getByTestId('card-reply-input')).toHaveCount(0);

      const { body } = await submitAndCapture(page, cardChoice(panel, 'Approve'));
      expect(body.decisions).toEqual([
        expect.objectContaining({
          decision: 'approve',
          tool_call_id: toolCallId,
        }),
      ]);
      await expectCompletedApprovalToolOutput(
        page,
        toolCallId,
        `E2E approval probe executed: ${originalValue}`,
      );
      await expectApprovalInvocationCount(originalValue, 1);
    } finally {
      clearApprovalInvocations(originalValue);
      await cleanupAgent(page, agentId);
    }
  });

  test('reviews and approves the authoritative hook-rewritten arguments', async ({ page }) => {
    test.setTimeout(120000);
    const label = uniqueLabel();
    const toolCallId = `call_e2e_approval_${label}`;
    const originalValue = `original-${label}`;
    const rewrittenValue = `rewritten-${label}`;
    let agentId: string | undefined;
    clearApprovalInvocations(originalValue, rewrittenValue);

    try {
      agentId = await createAndSelectApprovalAgent(page);
      const panel = await startApproval(
        page,
        label,
        REWRITTEN_APPROVAL_PROMPT_MARKER,
        APPROVAL_REASON,
      );

      await expect(panel.getByTestId('card-body')).toContainText(rewrittenValue);
      await expect(panel.getByTestId('card-body')).not.toContainText(originalValue);
      await cardChoice(panel, 'Edit').click();
      const editor = panel.getByTestId('card-edit-input');
      await expect(editor).toHaveValue(new RegExp(`rewritten-${label}`));
      await expect(editor).not.toHaveValue(new RegExp(`original-${label}`));
      await panel.getByTestId('card-edit-cancel').click();
      await expect(editor).toHaveCount(0);

      const { body } = await submitAndCapture(page, cardChoice(panel, 'Approve'));
      expect(body.decisions).toEqual([
        expect.objectContaining({
          decision: 'approve',
          tool_call_id: toolCallId,
        }),
      ]);

      await expectCompletedApprovalToolOutput(
        page,
        toolCallId,
        `E2E approval probe executed: ${rewrittenValue}`,
      );
      await expectApprovalInvocationCount(rewrittenValue, 1);
      await expectApprovalInvocationCount(originalValue, 0);
    } finally {
      clearApprovalInvocations(originalValue, rewrittenValue);
      await cleanupAgent(page, agentId);
    }
  });

  test('decides a rehydrated mixed batch call by call and submits it once', async ({ page }) => {
    test.setTimeout(120000);
    const label = uniqueLabel();
    const firstCallId = `call_e2e_approval_${label}_first`;
    const secondCallId = `call_e2e_approval_${label}_second`;
    const firstValue = `first-${label}`;
    const secondValue = `second-${label}`;
    const responseText = `manual batch result ${label}`;
    let agentId: string | undefined;
    clearApprovalInvocations(firstValue, secondValue);

    try {
      agentId = await createAndSelectApprovalAgent(page);
      await startApproval(page, label, BATCH_APPROVAL_PROMPT_MARKER);
      const conversationPath = new URL(page.url()).pathname;
      await expect(openApprovalLines(page)).toHaveCount(2);

      // Both calls are rebuilt from persisted state before any decision.
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect.poll(() => new URL(page.url()).pathname).toBe(conversationPath);
      const panel = approvalPanel(page);
      await expect(panel).toBeVisible({ timeout: 30000 });
      await expect(openApprovalLines(page)).toHaveCount(2);

      const position = panel.getByTestId('card-call-position');
      const submit = panel.getByTestId('card-call-submit');
      await expect(position).toHaveText('Call 1 of 2');
      await expect(panel.getByTestId('card-body')).toContainText(firstValue);
      await cardChoice(panel, 'Approve').click();

      await expect(position).toHaveText('Call 2 of 2');
      await expect(panel.getByTestId('card-body')).toContainText(secondValue);
      await expect(submit).toBeDisabled();
      await panel.getByTestId('card-reply-input').fill(responseText);
      await panel.getByTestId('card-reply-send').click();
      await expect(submit).toBeEnabled();

      await panel.getByTestId('card-call-back').click();
      await expect(position).toHaveText('Call 1 of 2');
      await expect(cardChoice(panel, 'Approve')).toHaveAttribute('aria-pressed', 'true');
      await panel.getByTestId('card-call-next').click();
      await expect(position).toHaveText('Call 2 of 2');

      const { body } = await submitAndCapture(page, submit);
      expect(body.decisions).toHaveLength(2);
      expect(body.decisions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            decision: 'approve',
            tool_call_id: firstCallId,
          }),
          expect.objectContaining({
            decision: 'respond',
            responseText,
            tool_call_id: secondCallId,
          }),
        ]),
      );

      await expectCompletedApprovalToolOutput(
        page,
        firstCallId,
        `E2E approval probe executed: ${firstValue}`,
      );
      await expectCompletedApprovalToolOutput(page, secondCallId, responseText);
      await expectApprovalInvocationCount(firstValue, 1);
      await expectApprovalInvocationCount(secondValue, 0);
      await expectNoOpenApproval(page);

      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect.poll(() => new URL(page.url()).pathname).toBe(conversationPath);
      await expectCompletedApprovalToolOutput(
        page,
        firstCallId,
        `E2E approval probe executed: ${firstValue}`,
      );
      await expectCompletedApprovalToolOutput(page, secondCallId, responseText);
      await expectApprovalInvocationCount(firstValue, 1);
      await expectApprovalInvocationCount(secondValue, 0);
      await expectNoOpenApproval(page);
    } finally {
      clearApprovalInvocations(firstValue, secondValue);
      await cleanupAgent(page, agentId);
    }
  });

  test('keeps a batch decision when the card dock is collapsed and expanded', async ({ page }) => {
    test.setTimeout(120000);
    const label = uniqueLabel();
    const firstValue = `first-${label}`;
    const secondValue = `second-${label}`;
    let agentId: string | undefined;
    clearApprovalInvocations(firstValue, secondValue);

    try {
      agentId = await createAndSelectApprovalAgent(page);
      const panel = await startApproval(page, label, BATCH_APPROVAL_PROMPT_MARKER);
      await cardChoice(panel, 'Approve').click();
      await expect(panel.getByTestId('card-call-position')).toHaveText('Call 2 of 2');

      await cardDock(page).getByRole('button', { name: 'Collapse cards' }).click();
      await expect(panel).toHaveCount(0);
      await cardDock(page).getByTestId('card-expand').click();
      await expect(panel).toBeVisible();

      await expect(panel.getByTestId('card-call-position')).toHaveText('Call 2 of 2');
      await panel.getByTestId('card-call-back').click();
      await expect(cardChoice(panel, 'Approve')).toHaveAttribute('aria-pressed', 'true');
      await expectApprovalInvocationCount(firstValue, 0);
    } finally {
      clearApprovalInvocations(firstValue, secondValue);
      await cleanupAgent(page, agentId);
    }
  });

  test('rehydrates a paused approval and its completed result across reloads', async ({ page }) => {
    test.setTimeout(120000);
    const label = uniqueLabel();
    const toolCallId = `call_e2e_approval_${label}`;
    const originalValue = `original-${label}`;
    const executedText = `E2E approval probe executed: ${originalValue}`;
    let agentId: string | undefined;
    clearApprovalInvocations(originalValue);

    try {
      agentId = await createAndSelectApprovalAgent(page);
      await startApproval(page, label);
      const conversationPath = new URL(page.url()).pathname;
      const panel = approvalPanel(page);

      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect.poll(() => new URL(page.url()).pathname).toBe(conversationPath);
      await expect(panel).toBeVisible({ timeout: 30000 });
      await expect(panel.getByTestId('card-title')).toHaveText(APPROVAL_REASON);

      await page.goto(NEW_CHAT_PATH, { waitUntil: 'domcontentloaded' });
      await expect(cardDock(page)).toHaveCount(0);
      await page.goto(conversationPath, { waitUntil: 'domcontentloaded' });
      await expect(panel).toBeVisible({ timeout: 30000 });
      await expect(panel.getByTestId('card-title')).toHaveText(APPROVAL_REASON);

      // A hidden dock comes back from the call's line in the transcript.
      await cardDock(page).getByRole('button', { name: 'Hide cards' }).click();
      await expect(panel).toHaveCount(0);
      await openApprovalLines(page).first().click();
      await expect(panel).toBeVisible();

      await submitAndCapture(page, cardChoice(panel, 'Approve'));
      await expectCompletedApprovalToolOutput(page, toolCallId, executedText);
      await expectApprovalInvocationCount(originalValue, 1);
      await expectNoOpenApproval(page);

      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect.poll(() => new URL(page.url()).pathname).toBe(conversationPath);
      await expectCompletedApprovalToolOutput(page, toolCallId, executedText);
      await expectApprovalInvocationCount(originalValue, 1);
      await expectNoOpenApproval(page);
    } finally {
      clearApprovalInvocations(originalValue);
      await cleanupAgent(page, agentId);
    }
  });

  test('submits a rehydrated approval when the status omits the generation epoch @scenario:approval-submit-without-epoch', async ({
    page,
  }) => {
    test.setTimeout(120000);
    const label = uniqueLabel();
    const toolCallId = `call_e2e_approval_${label}`;
    const originalValue = `original-${label}`;
    const executedText = `E2E approval probe executed: ${originalValue}`;
    let agentId: string | undefined;
    let statusHandler: ((route: Route) => Promise<void>) | undefined;
    clearApprovalInvocations(originalValue);

    try {
      agentId = await createAndSelectApprovalAgent(page);
      await startApproval(page, label);
      const conversationPath = new URL(page.url()).pathname;

      /** The status snapshot is where a reloaded page learns the generation epoch;
       *  without it the rehydrated card has no epoch to send. */
      let strippedEpochs = 0;
      statusHandler = async (route) => {
        const response = await route.fetch();
        const status = (await response.json()) as Record<string, unknown>;
        if (status.createdAt != null) {
          strippedEpochs++;
        }
        delete status.createdAt;
        await route.fulfill({ response, json: status });
      };
      await page.route('**/api/agents/chat/status/**', statusHandler);

      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect.poll(() => new URL(page.url()).pathname).toBe(conversationPath);
      const panel = approvalPanel(page);
      await expect(panel).toBeVisible({ timeout: 30000 });
      expect(strippedEpochs).toBeGreaterThan(0);

      const { body } = await submitAndCapture(page, cardChoice(panel, 'Approve'));
      expect(body.actionId).toBeTruthy();
      expect(body.conversationId).toBe(conversationPath.replace('/c/', ''));
      expect(body).not.toHaveProperty('generationCreatedAt');
      await expectCompletedApprovalToolOutput(page, toolCallId, executedText);
      await expectApprovalInvocationCount(originalValue, 1);
      await expectNoOpenApproval(page);
    } finally {
      if (statusHandler) {
        await unroute(page, '**/api/agents/chat/status/**', statusHandler);
      }
      clearApprovalInvocations(originalValue);
      await cleanupAgent(page, agentId);
    }
  });

  test('sends only one resume request for two synchronous approve clicks', async ({ page }) => {
    test.setTimeout(120000);
    const label = uniqueLabel();
    const toolCallId = `call_e2e_approval_${label}`;
    const originalValue = `original-${label}`;
    const executedText = `E2E approval probe executed: ${originalValue}`;
    let agentId: string | undefined;
    let releaseResume = () => undefined;
    let resumeHandler: ((route: Route) => Promise<void>) | undefined;
    clearApprovalInvocations(originalValue);

    try {
      agentId = await createAndSelectApprovalAgent(page);
      const panel = await startApproval(page, label);
      const approve = cardChoice(panel, 'Approve');

      let resumeRequests = 0;
      const resumeGate = new Promise<void>((resolve) => {
        releaseResume = resolve;
      });
      resumeHandler = async (route) => {
        resumeRequests++;
        if (resumeRequests === 1) {
          await resumeGate;
          await route.continue();
          return;
        }
        await route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'duplicate resume request' }),
        });
      };
      await page.route('**/api/agents/chat/resume', resumeHandler);

      await approve.evaluate((button: HTMLButtonElement) => {
        button.click();
        button.click();
      });
      await page.waitForTimeout(250);
      expect(resumeRequests).toBe(1);
      await expect(approve).toBeDisabled();
      await expect(cardChoice(panel, 'Reject')).toBeDisabled();
      releaseResume();

      await expectCompletedApprovalToolOutput(page, toolCallId, executedText);
      await expectApprovalInvocationCount(originalValue, 1);
      await expectNoOpenApproval(page);
      expect(resumeRequests).toBe(1);
    } finally {
      releaseResume();
      if (resumeHandler) {
        await unroute(page, '**/api/agents/chat/resume', resumeHandler);
      }
      clearApprovalInvocations(originalValue);
      await cleanupAgent(page, agentId);
    }
  });

  test('explains a transient resume error and retries the decision successfully', async ({
    page,
  }) => {
    test.setTimeout(120000);
    const label = uniqueLabel();
    const toolCallId = `call_e2e_approval_${label}`;
    const originalValue = `original-${label}`;
    const executedText = `E2E approval probe executed: ${originalValue}`;
    let agentId: string | undefined;
    let resumeHandler: ((route: Route) => Promise<void>) | undefined;
    clearApprovalInvocations(originalValue);

    try {
      agentId = await createAndSelectApprovalAgent(page);
      const panel = await startApproval(page, label);
      const approve = cardChoice(panel, 'Approve');

      let resumeRequests = 0;
      resumeHandler = async (route) => {
        resumeRequests++;
        if (resumeRequests === 1) {
          await route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({ message: 'temporary e2e failure' }),
          });
          return;
        }
        await route.continue();
      };
      await page.route('**/api/agents/chat/resume', resumeHandler);

      await Promise.all([
        page.waitForResponse(
          (response) => isResumeRequest(response.request()) && response.status() === 500,
        ),
        approve.click(),
      ]);
      await expect(panel.getByTestId('card-error')).toHaveText(APPROVAL_ERROR);
      await expect(approve).toBeEnabled();
      await expectApprovalInvocationCount(originalValue, 0);

      await Promise.all([
        page.waitForResponse(
          (response) => isResumeRequest(response.request()) && response.status() === 200,
        ),
        approve.click(),
      ]);
      await expectCompletedApprovalToolOutput(page, toolCallId, executedText);
      await expectApprovalInvocationCount(originalValue, 1);
      expect(resumeRequests).toBe(2);
      await expectNoOpenApproval(page);
    } finally {
      if (resumeHandler) {
        await unroute(page, '**/api/agents/chat/resume', resumeHandler);
      }
      clearApprovalInvocations(originalValue);
      await cleanupAgent(page, agentId);
    }
  });

  test('keeps a typed substitute response after a transient resume error', async ({ page }) => {
    test.setTimeout(120000);
    const label = uniqueLabel();
    const toolCallId = `call_e2e_approval_${label}`;
    const originalValue = `original-${label}`;
    const responseText = `retry response ${label}`;
    let agentId: string | undefined;
    let resumeHandler: ((route: Route) => Promise<void>) | undefined;
    clearApprovalInvocations(originalValue);

    try {
      agentId = await createAndSelectApprovalAgent(page);
      const panel = await startApproval(page, label);
      const responseInput = panel.getByTestId('card-reply-input');
      const send = panel.getByTestId('card-reply-send');
      await responseInput.fill(responseText);

      let resumeRequests = 0;
      resumeHandler = async (route) => {
        resumeRequests++;
        if (resumeRequests === 1) {
          await route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({ message: 'temporary e2e failure' }),
          });
          return;
        }
        await route.continue();
      };
      await page.route('**/api/agents/chat/resume', resumeHandler);

      await Promise.all([
        page.waitForResponse(
          (response) => isResumeRequest(response.request()) && response.status() === 500,
        ),
        send.click(),
      ]);
      await expect(panel.getByTestId('card-error')).toHaveText(APPROVAL_ERROR);
      await expect(responseInput).toHaveValue(responseText);
      await expect(send).toBeEnabled();

      await Promise.all([
        page.waitForResponse(
          (response) => isResumeRequest(response.request()) && response.status() === 200,
        ),
        send.click(),
      ]);
      await expectCompletedApprovalToolOutput(page, toolCallId, responseText);
      await expectApprovalInvocationCount(originalValue, 0);
      expect(resumeRequests).toBe(2);
      await expectNoOpenApproval(page);
    } finally {
      if (resumeHandler) {
        await unroute(page, '**/api/agents/chat/resume', resumeHandler);
      }
      clearApprovalInvocations(originalValue);
      await cleanupAgent(page, agentId);
    }
  });

  test('explains an expired resume action and the run still completes once resolved', async ({
    page,
  }) => {
    test.setTimeout(120000);
    const label = uniqueLabel();
    const toolCallId = `call_e2e_approval_${label}`;
    const originalValue = `original-${label}`;
    const executedText = `E2E approval probe executed: ${originalValue}`;
    let agentId: string | undefined;
    let capturedResumeBody: Record<string, unknown> | undefined;
    let backendResolved = false;
    let routeInstalled = false;
    clearApprovalInvocations(originalValue);
    const resumeHandler = async (route: Route) => {
      capturedResumeBody = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'expired e2e action' }),
      });
    };

    try {
      agentId = await createAndSelectApprovalAgent(page);
      const panel = await startApproval(page, label);
      await page.route('**/api/agents/chat/resume', resumeHandler);
      routeInstalled = true;

      await Promise.all([
        page.waitForResponse(
          (response) => isResumeRequest(response.request()) && response.status() === 409,
        ),
        cardChoice(panel, 'Approve').click(),
      ]);
      await expect(panel.getByTestId('card-error')).toHaveText(APPROVAL_EXPIRED);
      expect(capturedResumeBody).toBeDefined();

      await unroute(page, '**/api/agents/chat/resume', resumeHandler);
      routeInstalled = false;
      const token = await getAccessToken(page);
      await requestJson(page, {
        path: '/api/agents/chat/resume',
        token,
        method: 'POST',
        body: capturedResumeBody,
      });
      backendResolved = true;
      await expectCompletedApprovalToolOutput(page, toolCallId, executedText);
      await expectApprovalInvocationCount(originalValue, 1);
      await expectNoOpenApproval(page);
    } finally {
      if (routeInstalled) {
        await unroute(page, '**/api/agents/chat/resume', resumeHandler);
      }
      if (!backendResolved && capturedResumeBody) {
        const token = await getAccessToken(page);
        await requestJson(page, {
          path: '/api/agents/chat/resume',
          token,
          method: 'POST',
          body: capturedResumeBody,
        }).catch(() => undefined);
      }
      clearApprovalInvocations(originalValue);
      await cleanupAgent(page, agentId);
    }
  });

  test('locks the approval controls after an expired resume action', async ({ page }) => {
    test.setTimeout(120000);
    const label = uniqueLabel();
    let agentId: string | undefined;
    const expired = async (route: Route) => {
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'expired e2e action' }),
      });
    };

    try {
      agentId = await createAndSelectApprovalAgent(page);
      const panel = await startApproval(page, label);
      await page.route('**/api/agents/chat/resume', expired);
      await cardChoice(panel, 'Approve').click();
      await expect(panel.getByTestId('card-error')).toHaveText(APPROVAL_EXPIRED);
      for (const option of ['Approve', 'Reject', 'Edit']) {
        await expect(cardChoice(panel, option)).toBeDisabled();
      }
      await expect(panel.getByTestId('card-reply-input')).toBeDisabled();

      // Refresh re-reads the run: the pause it still lists stays locked, since it was refused once.
      const refresh = panel.getByTestId('card-refresh');
      await expect(refresh).toBeEnabled();
      await Promise.all([
        page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname.startsWith('/api/agents/chat/status/') &&
            response.ok(),
        ),
        refresh.click(),
      ]);
      await expect(refresh).toBeEnabled();
      await expect(panel.getByTestId('card-error')).toHaveText(APPROVAL_EXPIRED);
      await expect(cardChoice(panel, 'Approve')).toBeDisabled();
    } finally {
      await unroute(page, '**/api/agents/chat/resume', expired);
      await cleanupAgent(page, agentId);
    }
  });
});
