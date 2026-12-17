// Official UFO v3 userNameToFileName algorithm.
// Uppercase characters get a trailing "_" so "A" -> "A_.glif" never collides with "a.glif"
// on Windows NTFS or case-insensitive macOS APFS. Illegal characters are replaced with "_",
// and Windows reserved device names (CON, PRN, AUX, NUL, COM1-9, LPT1-9) get a trailing "_".

const ILLEGAL_CHARS = /["*+/:<>?[\]\\|\x00-\x1f\x7f]/g;

const RESERVED_DEVICE_NAMES = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`),
]);

const MAX_NAME_LENGTH = 255;

export function isReservedDeviceName(name: string): boolean {
  // Windows reserves the device name regardless of extension ("CON.txt"), and
  // Win32 strips trailing dots/spaces before matching.
  const stem = name.split('.')[0].replace(/[ .]+$/g, '').toLowerCase();
  return RESERVED_DEVICE_NAMES.has(stem);
}

/**
 * Mangles a UFO user name (glyph name or layer name) so it is a safe filename on
 * case-insensitive and Windows filesystems. The suffix is not added here.
 */
export function mangleUserName(userName: string): string {
  if (typeof userName !== 'string' || userName.length === 0) {
    throw new TypeError('UFO user name must be a non-empty string');
  }
  let out = '';
  for (const ch of userName) {
    const safe = ch.replace(ILLEGAL_CHARS, '_');
    out += safe;
    // Upper-case characters (e.g. "A", "É") get "_" appended to break case folding.
    if (safe !== safe.toLowerCase()) out += '_';
  }
  return out;
}

export interface UserNameToFileNameOptions {
  prefix?: string;
  suffix?: string;
  /** File names already present in the directory, compared case-insensitively. */
  existing?: Iterable<string>;
}

/**
 * Port of UFO v3 userNameToFileName: returns a unique, filesystem-safe file name
 * including optional prefix/suffix.
 */
export function userNameToFileName(
  userName: string,
  options: UserNameToFileNameOptions = {},
): string {
  const prefix = options.prefix ?? '';
  const suffix = options.suffix ?? '';
  let stem = prefix + mangleUserName(userName);

  if (isReservedDeviceName(stem) || isReservedDeviceName(stem + suffix)) {
    stem += '_';
  }

  const taken = new Set<string>();
  if (options.existing) {
    for (const name of options.existing) taken.add(String(name).toLowerCase());
  }

  const clamp = (s: string) => {
    if (s.length <= MAX_NAME_LENGTH) return s;
    return s.slice(0, MAX_NAME_LENGTH - suffix.length) + suffix;
  };

  let candidate = clamp(stem + suffix);
  if (!taken.has(candidate.toLowerCase())) return candidate;

  for (let counter = 1; counter < 100000; counter++) {
    const numbered = `${stem}${counter}`;
    candidate = clamp(numbered + suffix);
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  throw new Error(`Could not allocate a unique UFO filename for "${userName}"`);
}

/** Allocates a `.glif` file name for a glyph name. */
export function glyphFileName(glyphName: string, existing?: Iterable<string>): string {
  return userNameToFileName(glyphName, { suffix: '.glif', existing });
}
