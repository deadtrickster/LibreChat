import { sharedPrompt } from './useQueryParams';

const from = (params: Record<string, string>) => (name: string) => params[name];

describe('sharedPrompt', () => {
  it('joins title, text and link on their own lines', () => {
    expect(
      sharedPrompt(
        from({ share_title: 'A page', share_text: 'look', share_url: 'https://x.test/a' }),
      ),
    ).toBe('A page\nlook\nhttps://x.test/a');
  });

  it('does not repeat a title or link the text already holds', () => {
    expect(
      sharedPrompt(
        from({
          share_title: 'A page',
          share_text: 'A page https://x.test/a',
          share_url: 'https://x.test/a',
        }),
      ),
    ).toBe('A page https://x.test/a');
  });

  it('is empty without a share', () => {
    expect(sharedPrompt(from({}))).toBe('');
    expect(sharedPrompt(from({ share_text: '  ' }))).toBe('');
  });

  it('takes a link alone', () => {
    expect(sharedPrompt(from({ share_url: 'https://x.test/b' }))).toBe('https://x.test/b');
  });
});
