import { SETTINGS_PARAM, readSettingsTab, writeSettingsTab } from '../url';

describe('settings section in the address', () => {
  beforeEach(() => {
    window.history.replaceState({ idx: 3 }, '', '/c/abc?agent_id=a1');
  });

  it('writes the section beside the other parameters and keeps the router state', () => {
    writeSettingsTab('chat');
    expect(window.location.pathname).toBe('/c/abc');
    expect(new URLSearchParams(window.location.search).get('agent_id')).toBe('a1');
    expect(readSettingsTab()).toBe('chat');
    expect(window.history.state).toEqual({ idx: 3 });
  });

  it('removes only its own parameter on close', () => {
    writeSettingsTab('speech');
    writeSettingsTab(null);
    expect(window.location.search).toBe('?agent_id=a1');
    expect(new URLSearchParams(window.location.search).has(SETTINGS_PARAM)).toBe(false);
  });
});
