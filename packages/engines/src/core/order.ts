/**
 * Orders two strings by UTF-16 code unit, the same everywhere. Use it to sort ids and names, never
 * `localeCompare()`, whose order follows the host's locale (under `LANG=da_DK`, "aardvark" sorts after "zebra").
 * @experimental
 */
export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
