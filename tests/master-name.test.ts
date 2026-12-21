import { describe, expect, it } from 'vitest';
import { masterNameError } from '../src/core/master-name';

const masters = [
  { name: 'Light', styleName: 'Light' },
  { name: 'Bold', styleName: 'Bold' },
];

describe('masterNameError', () => {
  it('accepts a free name and a change of letter case', () => {
    expect(masterNameError('Black', 'Bold', masters)).toBeNull();
    expect(masterNameError('BOLD', 'Bold', masters)).toBeNull();
  });

  it('rejects empty, taken and folder-unsafe names', () => {
    expect(masterNameError('  ', 'Bold', masters)).not.toBeNull();
    expect(masterNameError('light', 'Bold', masters)).not.toBeNull();
    expect(masterNameError('A/B', 'Bold', masters)).not.toBeNull();
  });
});
