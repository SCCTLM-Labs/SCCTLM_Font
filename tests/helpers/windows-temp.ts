import { join } from 'node:path';

export const SHORT_TEMP = 'C:\\Users\\HONGDU~1\\AppData\\Local\\Temp';
export const LONG_TEMP = 'C:\\Users\\hongducdev\\AppData\\Local\\Temp';

/** Maps fake Windows short/long temp paths onto a real test temp directory. */
export function physicalTempPath(path: string, tempDir: string): string {
  const norm = path.replace(/\\/g, '/');
  for (const alias of [SHORT_TEMP, LONG_TEMP]) {
    const prefix = alias.replace(/\\/g, '/') + '/';
    if (norm.toLowerCase().startsWith(prefix.toLowerCase())) {
      return join(tempDir, ...norm.slice(prefix.length).split('/'));
    }
  }
  return path;
}
