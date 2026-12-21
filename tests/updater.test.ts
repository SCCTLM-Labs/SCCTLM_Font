import { describe, expect, it } from 'vitest';
import { isNewer, parseRelease } from '../src/bridge/updater';

describe('updater', () => {
  it('compares versions and reads the release asset', () => {
    expect(isNewer('v0.10.0', '0.9.1')).toBe(true);
    expect(isNewer('0.2.0', '0.2.0')).toBe(false);
    expect(isNewer('0.1.9', '0.2')).toBe(false);
    const release = parseRelease({
      tag_name: 'v0.2.0',
      assets: [{ name: 'SCCTLM_Font.zip', browser_download_url: 'https://example.test/a.zip' }],
    });
    expect(release).toEqual({ version: '0.2.0', url: 'https://example.test/a.zip' });
    expect(() => parseRelease({ tag_name: 'v0.3.0', assets: [] })).toThrow();
  });
});
