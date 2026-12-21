/** True when the panel runs on macOS. */
export const isMac = (): boolean => /mac/i.test(globalThis.navigator?.platform ?? '');

/** How a shortcut with the main modifier is written: ⌘S on macOS, Ctrl+S elsewhere. */
export const shortcutLabel = (key: string): string => (isMac() ? `⌘${key}` : `Ctrl+${key}`);

/** The key that deletes a glyph. Mac keyboards send Backspace for their delete key. */
export const isDeleteKey = (key: string): boolean => key === 'Delete' || (isMac() && key === 'Backspace');
