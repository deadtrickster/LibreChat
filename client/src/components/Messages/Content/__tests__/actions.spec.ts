import { ErrorTypes, ViolationTypes } from 'librechat-data-provider';
import { errorFixesFor } from '../Error/actions';

const payload = (value: Record<string, unknown>) =>
  `The model provider could not complete this request.\n${JSON.stringify(value)}`;

describe('errorFixesFor', () => {
  it('offers a retry and another model for a passing provider failure', () => {
    expect(
      errorFixesFor(
        payload({ type: ErrorTypes.UPSTREAM_MODEL_ERROR, status: 504, reason: 'provider_down' }),
      ),
    ).toEqual({ retry: true, switchModel: true, newChat: false });
    expect(errorFixesFor(JSON.stringify({ type: ErrorTypes.MODEL_STREAM_CLOSED }))).toEqual({
      retry: true,
      switchModel: true,
      newChat: false,
    });
    expect(errorFixesFor(JSON.stringify({ type: ErrorTypes.MODEL_EMPTY_RESPONSE }))?.retry).toBe(
      true,
    );
  });

  it('offers only another model when the provider itself is out', () => {
    expect(
      errorFixesFor(
        payload({ type: ErrorTypes.UPSTREAM_MODEL_ERROR, status: 402, reason: 'out_of_balance' }),
      ),
    ).toEqual({ retry: false, switchModel: true, newChat: false });
  });

  it('offers a new chat for a chat too long for the model', () => {
    expect(
      errorFixesFor(
        payload({ type: ErrorTypes.UPSTREAM_MODEL_ERROR, status: 400, reason: 'context_too_long' }),
      ),
    ).toEqual({ retry: false, switchModel: true, newChat: true });
    expect(
      errorFixesFor(JSON.stringify({ type: ErrorTypes.INPUT_LENGTH, info: '9000 / 8192' }))
        ?.newChat,
    ).toBe(true);
  });

  it('offers nothing for a failure that is not the model', () => {
    expect(errorFixesFor(JSON.stringify({ type: ViolationTypes.MESSAGE_LIMIT }))).toBeUndefined();
    expect(errorFixesFor(JSON.stringify({ type: ErrorTypes.MODERATION }))).toBeUndefined();
    expect(errorFixesFor('')).toBeUndefined();
  });

  it('treats provider prose with no payload as a passing failure', () => {
    expect(errorFixesFor('Error: 502 Bad Gateway')).toEqual({
      retry: true,
      switchModel: true,
      newChat: false,
    });
  });
});
