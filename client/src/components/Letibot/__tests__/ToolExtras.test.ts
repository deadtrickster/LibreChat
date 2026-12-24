import type { Agents, PartMetadata } from 'librechat-data-provider';
import { letibotToolContract } from '~/components/Letibot/ToolExtras';

type Call = Agents.ToolCall & PartMetadata;

function callOf(over: Partial<Call> = {}): Call {
  return {
    id: 'call_read_1',
    name: 'read_file',
    args: { path: 'notes.txt' },
    output: 'hello from notes\n',
    ...over,
  } as Call;
}

describe('letibotToolContract sizes', () => {
  it('measures the output it shows when the part kept no count', () => {
    const contract = letibotToolContract(callOf(), 'read');
    expect(contract.output_bytes).toBe(17);
    expect(contract.args_bytes).toBe(JSON.stringify({ path: 'notes.txt' }).length);
  });

  it('counts bytes, not characters', () => {
    const contract = letibotToolContract(callOf({ output: 'привет' }), 'read');
    expect(contract.output_bytes).toBe(12);
  });

  it('keeps the count the fence sent for a cut output', () => {
    const cut = callOf({ bytes: 90_000, outputTruncated: true } as Partial<Call>);
    expect(letibotToolContract(cut, 'read').output_bytes).toBe(90_000);
    const length = callOf({ outputLength: 4096, outputTruncated: true } as Partial<Call>);
    expect(letibotToolContract(length, 'read').output_bytes).toBe(4096);
  });

  it('says nothing about arguments a call did not have', () => {
    expect(letibotToolContract(callOf({ args: {} }), 'read').args_bytes).toBe(0);
  });

  it('reads `{}` text as no arguments, and keeps other argument text as the session sent it', () => {
    expect(letibotToolContract(callOf({ args: '{}' }), 'read').args).toEqual({});
    expect(letibotToolContract(callOf({ args: '{"path":"a.md"}' }), 'read').args).toBe(
      '{"path":"a.md"}',
    );
    const cut = callOf({
      args: '{"path":"a.md","note":"aaa',
      argsTruncated: true,
    } as Partial<Call>);
    expect(letibotToolContract(cut, 'read').args).toBe('{"path":"a.md","note":"aaa');
  });
});
