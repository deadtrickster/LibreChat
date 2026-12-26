import { composerHasDraft } from './composerDraft';

function mountComposer(html: string): HTMLElement {
  const composer = document.createElement('div');
  composer.innerHTML = html;
  document.body.appendChild(composer);
  return composer;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('composerHasDraft', () => {
  it('is false when there is no composer on the page', () => {
    expect(composerHasDraft()).toBe(false);
  });

  it('reads the textarea the composer writes into', () => {
    mountComposer('<textarea id="prompt-textarea"></textarea>');
    const textarea = document.getElementById('prompt-textarea') as HTMLTextAreaElement;

    expect(composerHasDraft()).toBe(false);

    textarea.value = 'half a sentence';
    expect(composerHasDraft()).toBe(true);

    textarea.value = '   \n ';
    expect(composerHasDraft()).toBe(false);
  });

  it('falls back to the text of a rich composer', () => {
    mountComposer('<div id="prompt-textarea" contenteditable="true">draft</div>');

    expect(composerHasDraft()).toBe(true);
  });

  it('counts a rooms composer that holds a draft or a line on its way', () => {
    mountComposer(
      '<textarea id="prompt-textarea"></textarea>' +
        '<form data-testid="letibot-room-composer"></form>',
    );
    const room = document.querySelector('[data-testid="letibot-room-composer"]') as HTMLElement;

    expect(composerHasDraft()).toBe(false);

    room.setAttribute('data-draft', 'true');
    expect(composerHasDraft()).toBe(true);
  });
});
