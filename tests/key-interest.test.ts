import { describe, expect, it } from 'vitest';
import { panelKeyInterest } from '../src/bridge/key-interest';

describe('panel key interest', () => {
  it('uses the key codes of each system and leaves system shortcuts alone', () => {
    const windows = panelKeyInterest(false);
    const mac = panelKeyInterest(true);
    // Ctrl+S on Windows, Command+S (macOS key code 1) on a Mac.
    expect(windows.some((k) => k.keyCode === 83 && k.ctrlKey)).toBe(true);
    expect(mac.some((k) => k.keyCode === 1 && k.metaKey)).toBe(true);
    // Delete (backspace on a Mac keyboard).
    expect(mac.some((k) => k.keyCode === 51 && !k.metaKey)).toBe(true);
    // Command+Q and Alt+F4 are never taken.
    expect(mac.some((k) => k.keyCode === 12 && k.metaKey)).toBe(false);
    expect(windows.some((k) => k.keyCode === 115 && k.altKey)).toBe(false);
  });
});
