export type RangeRequest =
  | { readonly kind: "none" }
  | { readonly kind: "range"; readonly start: number; readonly end: number }
  | { readonly kind: "unsatisfiable" };

const SINGLE_RANGE = /^bytes=(\d*)-(\d*)$/;

/**
 * Parses a `Range` header against an entry of `size` bytes into a byte range
 * with an exclusive `end`. A missing header, a header in a unit other than
 * bytes, and a bytes header that is malformed, holds several ranges or is
 * inverted (`9-3`) are `none`: RFC 9110 lets a server ignore such a header and
 * serve the whole entry. A single valid range that starts at or past `size`,
 * or a zero-length suffix (`-0`), is `unsatisfiable`.
 */
export function parseRange(header: string | null, size: number): RangeRequest {
  if (header === null) {
    return { kind: "none" };
  }
  const value = header.trim();
  if (!/^bytes\s*=/i.test(value)) {
    return { kind: "none" };
  }
  const match = SINGLE_RANGE.exec(value);
  if (match === null || (match[1] === "" && match[2] === "")) {
    return { kind: "none" };
  }
  const [, first, last] = match as unknown as [string, string, string];
  if (first === "") {
    const suffix = Number(last);
    if (suffix === 0) {
      return { kind: "unsatisfiable" };
    }
    return { kind: "range", start: Math.max(0, size - suffix), end: size };
  }
  const start = Number(first);
  if (last !== "" && Number(last) < start) {
    return { kind: "none" };
  }
  if (start >= size) {
    return { kind: "unsatisfiable" };
  }
  if (last === "") {
    return { kind: "range", start, end: size };
  }
  const inclusiveEnd = Number(last);
  return { kind: "range", start, end: Math.min(inclusiveEnd + 1, size) };
}
