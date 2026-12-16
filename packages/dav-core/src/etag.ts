// SPDX-License-Identifier: BSD-3-Clause
export function isStrongEtag(value: unknown): value is string {
  return typeof value === 'string' && /^"[^"\r\n]*"$/u.test(value);
}
