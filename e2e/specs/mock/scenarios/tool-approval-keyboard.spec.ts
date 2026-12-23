import { expect, test } from '@playwright/test';
import type { Page, Request } from '@playwright/test';
import type { ApprovalResumeBody } from '../approvals.helpers';
import {
  uniqueLabel,
  cardDock,
  startApproval,
  isResumeRequest,
  clearApprovalInvocations,
  createAndSelectApprovalAgent,
  expectApprovalInvocationCount,
} from '../approvals.helpers';
import { cleanupAgent, closeMobileDrawer } from '../agents.helpers';
import { messagesView } from '../helpers';

/**
 * Keyboard control of a live tool approval on the pinned card. The fake model pauses a real agent
 * run on the approval MCP tool for `E2E_TOOL_APPROVAL:`; the card and resume request are the
 * production ones.
 */

function recordResumes(page: Page) {
  const resumes: Request[] = [];
  page.on('request', (request) => {
    if (isResumeRequest(request)) {
      resumes.push(request);
    }
  });
  return resumes;
}

test.describe('tool approval keyboard control', () => {
  test('a substitute response is submitted from the keyboard @scenario:approval-response-submits-from-keyboard', async ({
    page,
  }) => {
    test.setTimeout(120000);
    const label = uniqueLabel();
    const value = `original-${label}`;
    const responseText = `typed result ${label}`;
    let agentId: string | undefined;
    clearApprovalInvocations(value);

    try {
      agentId = await createAndSelectApprovalAgent(page);
      await closeMobileDrawer(page);
      const panel = await startApproval(page, label);
      const resumes = recordResumes(page);

      await panel.getByTestId('card-reply-input').click();
      await page.keyboard.type(responseText);
      expect(resumes).toHaveLength(0);

      const [resume] = await Promise.all([
        page.waitForRequest(isResumeRequest),
        page.keyboard.press('Enter'),
      ]);
      const body = resume.postDataJSON() as ApprovalResumeBody;
      expect(body.decisions).toEqual([
        expect.objectContaining({ decision: 'respond', responseText }),
      ]);
      await expect(cardDock(page)).toHaveCount(0, { timeout: 30000 });
      await expect(
        messagesView(page)
          .getByText(/^E2E approval outcomes:/)
          .last(),
      ).toBeVisible({ timeout: 30000 });
      await expectApprovalInvocationCount(value, 0);
      expect(resumes).toHaveLength(1);
    } finally {
      clearApprovalInvocations(value);
      await cleanupAgent(page, agentId);
    }
  });

  test('edited arguments are submitted with Ctrl+Enter @scenario:approval-edit-submits-from-keyboard', async ({
    page,
  }) => {
    test.setTimeout(120000);
    const label = uniqueLabel();
    const value = `original-${label}`;
    const edited = `edited-${label}`;
    let agentId: string | undefined;
    clearApprovalInvocations(value, edited);

    try {
      agentId = await createAndSelectApprovalAgent(page);
      await closeMobileDrawer(page);
      const panel = await startApproval(page, label);
      const resumes = recordResumes(page);

      await panel
        .locator('[data-testid^="card-choice-"]')
        .filter({ hasText: /^\d+\. Edit$/ })
        .click();
      const editor = panel.getByTestId('card-edit-input');
      await editor.fill(JSON.stringify({ value: edited }));
      await editor.press('Enter');
      expect(resumes).toHaveLength(0);

      const [resume] = await Promise.all([
        page.waitForRequest(isResumeRequest),
        editor.press('Control+Enter'),
      ]);
      const body = resume.postDataJSON() as ApprovalResumeBody;
      expect(body.decisions).toEqual([
        expect.objectContaining({ decision: 'edit', editedArguments: { value: edited } }),
      ]);
      await expect(cardDock(page)).toHaveCount(0, { timeout: 30000 });
      await expectApprovalInvocationCount(edited, 1);
      await expectApprovalInvocationCount(value, 0);
      expect(resumes).toHaveLength(1);
    } finally {
      clearApprovalInvocations(value, edited);
      await cleanupAgent(page, agentId);
    }
  });
});
