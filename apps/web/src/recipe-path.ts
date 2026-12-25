/** Builds a web path with the decoded recipe ref encoded as a single route segment. */
export function recipePath(ref: string): string {
  return `/recipes/${encodeURIComponent(ref)}`;
}
