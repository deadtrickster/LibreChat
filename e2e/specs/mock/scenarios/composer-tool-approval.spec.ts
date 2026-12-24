import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  APPROVAL_REASON,
  APPROVAL_PROMPT_MARKER,
  uniqueLabel,
  cardChoice,
  approvalPanel,
  isResumeRequest,
  openApprovalLines,
  expectNoOpenApproval,
  clearApprovalInvocations,
  createAndSelectApprovalAgent,
  expectApprovalInvocationCount,
} from '../approvals.helpers';
import { messagesView, replyPrompt, replyText, sendMessage } from '../helpers';
import { cleanupAgent, closeMobileDrawer } from '../agents.helpers';

async function startWithApprovalAgent(page: Page): Promise<string> {
  const agentId = await createAndSelectApprovalAgent(page);
  await closeMobileDrawer(page);
  return agentId;
}

async function expectComposerReview(page: Page) {
  const panel = approvalPanel(page);
  await expect(panel).toBeVisible({ timeout: 30000 });
  await expect(panel.getByTestId('card-title')).toHaveText(APPROVAL_REASON);
  await expect(openApprovalLines(page)).toHaveCount(1);
  return panel;
}

async function approveFromComposer(page: Page) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (candidate) => isResumeRequest(candidate.request()) && candidate.status() === 200,
    ),
    cardChoice(approvalPanel(page), 'Approve').click(),
  ]);
  return response;
}

async function expectRunCompleted(page: Page, value: string) {
  await expect(
    messagesView(page)
      .getByText(/^E2E approval outcomes:/)
      .last(),
  ).toBeVisible({
    timeout: 30000,
  });
  await expectApprovalInvocationCount(value, 1);
  await expectNoOpenApproval(page);
}

test.describe('composer tool approval review', () => {
  test('@scenario:composer-review-opens-when-a-new-chat-pauses-for-approval', async ({ page }) => {
    test.setTimeout(120000);
    const label = uniqueLabel();
    const value = `original-${label}`;
    let agentId: string | undefined;
    clearApprovalInvocations(value);

    try {
      agentId = await startWithApprovalAgent(page);
      const response = await sendMessage(page, `${APPROVAL_PROMPT_MARKER}${label}`);
      expect(response.ok()).toBeTruthy();
      await expect(page).toHaveURL(/\/c\/(?!new)/, { timeout: 15000 });

      await expectComposerReview(page);
      await approveFromComposer(page);
      await expectRunCompleted(page, value);
    } finally {
      clearApprovalInvocations(value);
      await cleanupAgent(page, agentId);
    }
  });

  test('@scenario:composer-review-opens-when-a-follow-up-turn-pauses-for-approval', async ({
    page,
  }) => {
    test.setTimeout(120000);
    const label = uniqueLabel();
    const value = `original-${label}`;
    let agentId: string | undefined;
    clearApprovalInvocations(value);

    try {
      agentId = await startWithApprovalAgent(page);
      await sendMessage(page, replyPrompt(label));
      await expect(page).toHaveURL(/\/c\/(?!new)/, { timeout: 15000 });
      await expect(messagesView(page).getByText(replyText(label))).toBeVisible({
        timeout: 30000,
      });
      const conversationPath = new URL(page.url()).pathname;
      await expectNoOpenApproval(page);

      const response = await sendMessage(page, `${APPROVAL_PROMPT_MARKER}${label}`);
      expect(response.ok()).toBeTruthy();
      await expectComposerReview(page);
      expect(new URL(page.url()).pathname).toBe(conversationPath);

      await approveFromComposer(page);
      await expectRunCompleted(page, value);
    } finally {
      clearApprovalInvocations(value);
      await cleanupAgent(page, agentId);
    }
  });
});
