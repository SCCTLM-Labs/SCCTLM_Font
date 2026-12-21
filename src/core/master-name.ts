/** Why a master cannot be renamed to `next`, or null when the name is free. */
export function masterNameError(
  next: string,
  current: string,
  masters: readonly { name: string; styleName: string }[],
): string | null {
  const name = next.trim();
  if (!name) return 'Tên master đang để trống.';
  // The name is also a folder name on disk.
  if (/[\\/:*?"<>|]/.test(name) || name.endsWith('.')) {
    return 'Tên master không được chứa \\ / : * ? " < > | hoặc kết thúc bằng dấu chấm.';
  }
  const taken = masters.some(
    (master) =>
      master.name !== current &&
      [master.name, master.styleName].some((other) => other.toLowerCase() === name.toLowerCase()),
  );
  return taken ? `Đã có master tên "${name}".` : null;
}
