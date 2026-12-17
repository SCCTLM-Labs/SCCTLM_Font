import { describe, expect, it } from 'vitest';
import {
  glyphFileName,
  isReservedDeviceName,
  mangleUserName,
  userNameToFileName,
} from '../src/core/ufo-filename';

describe('ufo-filename (UFO v3 userNameToFileName)', () => {
  it('mangles uppercase with a trailing underscore so A and a never collide', () => {
    expect(glyphFileName('A')).toBe('A_.glif');
    expect(glyphFileName('a')).toBe('a.glif');
    expect(glyphFileName('A').toLowerCase()).not.toBe(glyphFileName('a').toLowerCase());
    expect(glyphFileName('Aacute')).toBe('A_acute.glif');
    expect(mangleUserName('ABC')).toBe('A_B_C_');
    expect(mangleUserName('café')).toBe('café');
  });

  it('escapes Windows reserved device names', () => {
    for (const reserved of ['con', 'prn', 'aux', 'nul', 'com1', 'com9', 'lpt1', 'lpt9']) {
      expect(glyphFileName(reserved)).toBe(`${reserved}_.glif`);
    }
    // Uppercase characters already gain their own underscores (A -> A_), so uppercase
    // device names are mangled out of the reserved set but stay case-distinct.
    expect(glyphFileName('CON')).toBe('C_O_N_.glif');
    expect(glyphFileName('Lpt9')).toBe('L_pt9.glif');
    expect(isReservedDeviceName('CON.txt')).toBe(true);
    expect(isReservedDeviceName('nul.')).toBe(true);
    expect(isReservedDeviceName('console')).toBe(false);
    expect(isReservedDeviceName('COM10')).toBe(false);
  });

  it('replaces characters that are illegal on Windows and POSIX filesystems', () => {
    expect(glyphFileName('a/b:c*d?e')).toBe('a_b_c_d_e.glif');
    expect(glyphFileName('x\\y|z')).toBe('x_y_z.glif');
    expect(glyphFileName('uni1EA5')).toBe('uni1E_A_5.glif');
  });

  it('deduplicates against existing names case-insensitively', () => {
    expect(glyphFileName('a', ['a.glif'])).toBe('a1.glif');
    expect(glyphFileName('A', ['A_.glif'])).toBe('A_1.glif');
    expect(glyphFileName('a', ['A.GLIF'])).toBe('a1.glif');
    expect(userNameToFileName('combo', { prefix: 'mark.', suffix: '.glif' })).toBe('mark.combo.glif');
  });

  it('allocates distinct filenames for A and a in the same directory', () => {
    const first = glyphFileName('A');
    const second = glyphFileName('a', [first]);
    expect(first).toBe('A_.glif');
    expect(second).toBe('a.glif');
  });

  it('rejects empty user names', () => {
    expect(() => mangleUserName('')).toThrow(TypeError);
    expect(() => glyphFileName('')).toThrow(TypeError);
  });
});
