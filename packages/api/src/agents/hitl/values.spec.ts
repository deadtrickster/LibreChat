import type { Agents, TToolApprovalPolicy } from 'librechat-data-provider';
import {
  APPROVAL_VALUES,
  approvalValueGuard,
  clearApprovalValues,
  holdApprovalValues,
  markToolApprovalValueEntry,
  takeApprovalValue,
  takeApprovalValuesFromBody,
  unexpectedApprovalValues,
} from './values';
import type { ApprovalValueCarrier } from './values';

const SENTINEL = 'sentinel-value-9b1e';

const policy: TToolApprovalPolicy = {
  enabled: true,
  ask: ['mcp:probe:approval_*'],
  valueEntry: ['mcp:probe:approval_secret'],
  allowAlways: true,
};

const payload = (): Agents.ToolApprovalInterruptPayload => ({
  type: 'tool_approval',
  action_requests: [
    {
      name: 'approval_secret_mcp_probe',
      arguments: { command: 'sudo true' },
      tool_call_id: 'tc-1',
    },
    { name: 'approval_probe_mcp_probe', arguments: {}, tool_call_id: 'tc-2' },
  ],
  review_configs: [
    {
      action_name: 'approval_secret_mcp_probe',
      tool_call_id: 'tc-1',
      allowed_decisions: ['approve', 'reject', 'respond'],
      allow_always: true,
    },
    {
      action_name: 'approval_probe_mcp_probe',
      tool_call_id: 'tc-2',
      allowed_decisions: ['approve', 'reject'],
      allow_always: true,
    },
  ],
});

afterEach(() => clearApprovalValues());

describe('marking the calls that need a value', () => {
  it('marks only the named tool, masked, and takes "Always allow" away from it', () => {
    const marked = markToolApprovalValueEntry(payload(), policy);
    expect(marked.review_configs[0].value_entry).toEqual({ masked: true });
    expect(marked.review_configs[0].allow_always).toBeUndefined();
    expect(marked.review_configs[1].value_entry).toBeUndefined();
    expect(marked.review_configs[1].allow_always).toBe(true);
  });

  it('leaves the payload alone with no valueEntry list or with approval off', () => {
    const original = payload();
    expect(markToolApprovalValueEntry(original, { ...policy, valueEntry: [] })).toBe(original);
    expect(markToolApprovalValueEntry(original, { ...policy, enabled: false })).toBe(original);
    expect(markToolApprovalValueEntry(original, undefined)).toBe(original);
  });
});

describe('a value in the resume body', () => {
  const request = (decisions: unknown[]): ApprovalValueCarrier => ({ body: { decisions } });

  it('leaves the body as a plain approve and the value only under the symbol', () => {
    const req = request([
      { tool_call_id: 'tc-1', decision: 'value', value: SENTINEL },
      { tool_call_id: 'tc-2', decision: 'approve' },
    ]);
    expect(takeApprovalValuesFromBody(req)).toEqual({});
    expect(req.body?.decisions).toEqual([
      { tool_call_id: 'tc-1', decision: 'approve' },
      { tool_call_id: 'tc-2', decision: 'approve' },
    ]);
    expect(JSON.stringify(req)).not.toContain(SENTINEL);
    expect(JSON.stringify(req.body)).not.toContain(SENTINEL);
    expect(req[APPROVAL_VALUES]?.get('tc-1')).toBe(SENTINEL);
  });

  it('refuses an empty, oversized, duplicated or misplaced value and keeps none of it', () => {
    for (const decisions of [
      [{ tool_call_id: 'tc-1', decision: 'value', value: '' }],
      [{ tool_call_id: 'tc-1', decision: 'value', value: 'x'.repeat(5000) }],
      [{ tool_call_id: 'tc-1', decision: 'approve', value: SENTINEL }],
      [
        { tool_call_id: 'tc-1', decision: 'value', value: SENTINEL },
        { tool_call_id: 'tc-1', decision: 'value', value: SENTINEL },
      ],
    ]) {
      const req = request(decisions);
      expect(takeApprovalValuesFromBody(req).error).toBeDefined();
      expect(req[APPROVAL_VALUES]).toBeUndefined();
      expect(JSON.stringify(req.body)).not.toContain(SENTINEL);
    }
  });

  it('names a value the paused action never asked for', () => {
    const req = request([
      { tool_call_id: 'tc-1', decision: 'value', value: SENTINEL },
      { tool_call_id: 'tc-2', decision: 'value', value: SENTINEL },
    ]);
    takeApprovalValuesFromBody(req);
    expect(unexpectedApprovalValues(req, markToolApprovalValueEntry(payload(), policy))).toEqual([
      'tc-2',
    ]);
  });
});

describe('a held value', () => {
  it('reaches its call once, for its user only, and leaves the request', () => {
    const req: ApprovalValueCarrier = { body: { decisions: [] } };
    req[APPROVAL_VALUES] = new Map([['tc-1', SENTINEL]]);
    expect(holdApprovalValues('user-a', req)).toBe(1);
    expect(req[APPROVAL_VALUES]).toBeUndefined();
    expect(takeApprovalValue('user-b', 'tc-1')).toBeUndefined();
    expect(takeApprovalValue('user-a', 'tc-1')).toBe(SENTINEL);
    expect(takeApprovalValue('user-a', 'tc-1')).toBeUndefined();
  });

  it('expires when the call never takes it', () => {
    jest.useFakeTimers();
    try {
      const req: ApprovalValueCarrier = {};
      req[APPROVAL_VALUES] = new Map([['tc-1', SENTINEL]]);
      holdApprovalValues('user-a', req);
      jest.advanceTimersByTime(11 * 60 * 1000);
      expect(takeApprovalValue('user-a', 'tc-1')).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('the resume route guard', () => {
  const res = () => {
    const json = jest.fn();
    return { status: jest.fn(() => ({ json })), json };
  };

  it('strips the value before the next middleware and passes other routes untouched', () => {
    const next = jest.fn();
    const req = {
      method: 'POST',
      path: '/resume',
      body: { decisions: [{ tool_call_id: 'tc-1', decision: 'value', value: SENTINEL }] },
    } as Parameters<typeof approvalValueGuard>[0];
    approvalValueGuard(req, res(), () => {
      next(JSON.stringify(req.body));
    });
    expect(next).toHaveBeenCalledWith(expect.not.stringContaining(SENTINEL));

    const chat = { method: 'POST', path: '/', body: { text: SENTINEL } } as Parameters<
      typeof approvalValueGuard
    >[0] & { body: { text: string } };
    const passed = jest.fn();
    approvalValueGuard(chat, res(), passed);
    expect(passed).toHaveBeenCalled();
    expect(chat.body.text).toBe(SENTINEL);
  });

  it('answers 400 for a malformed value and never calls on', () => {
    const next = jest.fn();
    const out = res();
    approvalValueGuard(
      {
        method: 'POST',
        path: '/resume',
        body: { decisions: [{ tool_call_id: 'tc-1', decision: 'value', value: 7 }] },
      },
      out,
      next,
    );
    expect(out.status).toHaveBeenCalledWith(400);
    expect(next).not.toHaveBeenCalled();
  });
});
