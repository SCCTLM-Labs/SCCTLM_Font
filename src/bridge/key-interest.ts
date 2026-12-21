// While the panel has keyboard focus, CEP hands the keys listed here to the panel instead of
// running Illustrator's shortcuts. Clicking back into Illustrator moves focus, and its own
// shortcuts work again.

export interface KeyInterest {
  keyCode: number;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/** Every ordinary key (Windows virtual-key codes), alone and with Ctrl / Alt / Shift. */
export function panelKeyInterest(): KeyInterest[] {
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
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

export function claimPanelKeys(): void {
  const cep = (globalThis as { __adobe_cep__?: { registerKeyEventsInterest?(keys: string): void } }).__adobe_cep__;
  cep?.registerKeyEventsInterest?.(JSON.stringify(panelKeyInterest()));
}
