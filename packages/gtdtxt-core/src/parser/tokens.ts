// SPDX-License-Identifier: BSD-3-Clause
// Token rules shared by every reader and writer of GTD.txt lines.
// See APP_SPEC §14 and the GTD.txt "Considerations for apps": a token is
// metadata only when its key starts with a letter and contains only letters,
// digits, `_` or `-`, and its value is not empty. `http`/`https` keys are
// description text, so a bare link stays readable.

const metadataKey = /^\p{L}[\p{L}\p{N}_-]*$/u;
const linkKeys = new Set(['http', 'https']);

export type MetadataToken = { key: string; value: string };

export function metadataToken(token: string): MetadataToken | null {
  const separator = token.indexOf(':');
  if (separator < 1 || separator === token.length - 1) return null;
  const key = token.slice(0, separator);
  if (!metadataKey.test(key) || linkKeys.has(key.toLowerCase())) return null;
  return { key, value: token.slice(separator + 1) };
}

export function isMetadataToken(token: string): boolean {
  return metadataToken(token) !== null;
}

export function isProjectToken(token: string): boolean {
  return token.length > 1 && token.startsWith('+');
}

export function isContextToken(token: string): boolean {
  return token.length > 1 && token.startsWith('@');
}

/** Description words are every token that is not a tag or metadata. */
export function isDescriptionToken(token: string): boolean {
  return !isProjectToken(token) && !isContextToken(token) && !isMetadataToken(token);
}

// Text values store spaces as `_`. Links use `%20`. Native file paths also escape literal percent signs.
export const encodedLinkKeys = new Set(['file', 'url']);

export function encodeMetadataValue(key: string, value: string): string {
  const trimmed = key === 'file' ? value.trim().replace(/%/gu, '%25') : value.trim();
  if (encodedLinkKeys.has(key)) return trimmed.replace(/\s/gu, (space) => space === ' ' ? '%20' : encodeURIComponent(space));
  return trimmed.replace(/\s+/gu, '_');
}

export function displayMetadataValue(key: string, value: string): string {
  if (encodedLinkKeys.has(key)) return value;
  return value.replace(/_/gu, ' ');
}

export function decodeLinkValue(value: string): string {
  return value.replace(/%20/giu, ' ');
}
