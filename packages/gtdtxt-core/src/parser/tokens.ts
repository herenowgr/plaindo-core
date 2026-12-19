// SPDX-License-Identifier: MIT
import type { CollectionFile } from '../models/document.ts';

// Match the GTD.txt record grammar. An empty after: is preserved for validation.
const metadataKey = /^[A-Za-z][A-Za-z0-9_-]*$/u;
export const datePattern = /^\d{4}-\d{2}-\d{2}$/u;

export function isCalendarDate(value: string): boolean {
  if (!datePattern.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export type MetadataToken = { key: string; value: string };

export function metadataToken(token: string, file?: CollectionFile): MetadataToken | null {
  const separator = token.indexOf(':');
  if (separator < 1 || (separator === token.length - 1 && token !== 'after:')) return null;
  const key = token.slice(0, separator);
  if (!metadataKey.test(key) || /^https?:\/\//iu.test(token) || (key === 'h' && file && file !== 'horizons.txt')) return null;
  return { key, value: token.slice(separator + 1) };
}

export function isMetadataToken(token: string, file?: CollectionFile): boolean {
  return metadataToken(token, file) !== null;
}

export function isProjectToken(token: string): boolean {
  return token.length > 1 && token.startsWith('+');
}

export function isContextToken(token: string): boolean {
  return token.length > 1 && token.startsWith('@');
}

/** Description words are every token that is not a tag or metadata. */
export function isDescriptionToken(token: string, file?: CollectionFile): boolean {
  return !isProjectToken(token) && !isContextToken(token) && !isMetadataToken(token, file);
}

// The who: field stores spaces as `_`. Links use `%20`. File paths also escape literal percent signs.
export const encodedLinkKeys = new Set(['file', 'url']);

export function encodeMetadataValue(key: string, value: string): string {
  const trimmed = key === 'file' ? value.trim().replace(/%/gu, '%25') : value.trim();
  if (encodedLinkKeys.has(key)) return trimmed.replace(/\s/gu, (space) => space === ' ' ? '%20' : encodeURIComponent(space));
  if (key === 'who') return trimmed.replace(/\s+/gu, '_');
  if (/\s/u.test(value)) throw new Error(`The ${key}: value must be a single token.`);
  return value;
}

export function displayMetadataValue(key: string, value: string): string {
  return key === 'who' ? value.replace(/_/gu, ' ') : value;
}

export function decodeLinkValue(value: string): string {
  return value.replace(/%20/giu, ' ');
}
