// While the panel has keyboard focus, CEP hands the keys listed here to the panel instead of
// running Illustrator's shortcuts. Clicking back into Illustrator moves focus, and its own
// shortcuts work again. Key codes differ per system: Windows virtual keys, macOS virtual keys.

import { isMac } from './platform';

export interface KeyInterest {
  keyCode: number;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey?: boolean;
}

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** Every ordinary key on Windows, alone and with Ctrl / Alt / Shift. */
function windowsKeys(): KeyInterest[] {
  const codes = [
    8, 9, 13, 27, // Backspace, Tab, Enter, Esc
    ...range(32, 40), // Space, page keys, End, Home, arrows
    45, 46, // Insert, Delete
    ...range(48, 57), // 0-9
    ...range(65, 90), // A-Z
    ...range(96, 111), // number pad
    ...range(112, 123), // F1-F12
    ...range(186, 192), // ; = , - . / `
    ...range(219, 222), // [ \ ] '
  ];
  const keys: KeyInterest[] = [];
  for (const keyCode of codes) {
    for (let mods = 0; mods < 8; mods++) {
      const altKey = (mods & 2) !== 0;
      // Alt+Tab, Alt+F4 and the like stay with Windows.
      if (altKey && (keyCode === 9 || keyCode === 27 || keyCode === 115)) continue;
      keys.push({ keyCode, ctrlKey: (mods & 1) !== 0, altKey, shiftKey: (mods & 4) !== 0 });
    }
  }
  return keys;
}

/** Every ordinary key on macOS, alone and with Command / Option / Shift. */
function macKeys(): KeyInterest[] {
  // 54-63 are the modifier keys themselves.
  const codes = [...range(0, 53), ...range(64, 126)];
  // Command+H, M, Q, Tab, Space and ` stay with macOS.
  const system = new Set([4, 46, 12, 48, 49, 50]);
  const keys: KeyInterest[] = [];
  for (const keyCode of codes) {
    for (let mods = 0; mods < 8; mods++) {
      const metaKey = (mods & 1) !== 0;
      if (metaKey && system.has(keyCode)) continue;
      keys.push({ keyCode, ctrlKey: false, metaKey, altKey: (mods & 2) !== 0, shiftKey: (mods & 4) !== 0 });
    }
  }
  return keys;
}

export function panelKeyInterest(mac = isMac()): KeyInterest[] {
  return mac ? macKeys() : windowsKeys();
}

export function claimPanelKeys(): void {
  const cep = (globalThis as { __adobe_cep__?: { registerKeyEventsInterest?(keys: string): void } }).__adobe_cep__;
  cep?.registerKeyEventsInterest?.(JSON.stringify(panelKeyInterest()));
}
