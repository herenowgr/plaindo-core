// SPDX-License-Identifier: MIT
export function isStrongEtag(value: unknown): value is string {
  return typeof value === 'string' && /^"[^"\r\n]*"$/u.test(value);
}
