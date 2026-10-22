/** Preserve the archive's UTF-16 code-unit ordering without locale dependence. */
export function compareText(
  left: string | undefined,
  right: string | undefined,
): number {
  if (left === right) return 0;
  if (left === undefined) return 1;
  if (right === undefined) return -1;
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
