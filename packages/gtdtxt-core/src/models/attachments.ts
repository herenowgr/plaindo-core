// SPDX-License-Identifier: BSD-3-Clause
import { collectionFiles, contextsFile } from './document.ts';
import { encodeMetadataValue } from '../parser/tokens.ts';

/** GTD.txt: the folder for files linked from records. */
export const filesFolder = 'files';

export type StagedAttachment = { id: string; name: string };
export type AttachmentUpload = { id: string; path: string; state: 'queued' | 'attempted' | 'collision' };
export type AttachmentEntry = { path: string; directory: boolean };

/**
 * The collection-relative path a `file:` value points to. Spaces are written
 * as `%20` in the line (GTD.txt considerations). Every percent-encoding is decoded
 * before the path is checked, so `%2E%2E` cannot lead outside the collection.
 */
export function attachmentPath(value: string, directory = false): string | undefined {
  // Decode once, before the path is checked. A % that does not start a valid escape, as in a hand-written
  // file:files/50%off.pdf, stays as written (GTD.txt CONSIDERATIONS, 2026-12-13); every valid escape is still
  // decoded first, so %2E%2E cannot slip past the check.
  return normalizeAttachmentPath(decodeLinkValue(value), directory);
}

/** Decodes valid percent-escapes and keeps any other % as a literal character. */
export function decodeLinkValue(value: string): string {
  try { return decodeURIComponent(value); } catch { /* hand-written % below */ }
  return value.replace(/(?:%[\da-f]{2})+/giu, (run) => {
    try { return decodeURIComponent(run); } catch { return run; }
  });
}

/** Validates a native folder-browser path whose segments already contain literal characters. */
export function normalizeAttachmentPath(value: string, directory = false): string | undefined {
  if (value.startsWith('/') || /^[a-z][a-z\d+.-]*:/iu.test(value) || /[\\\u0000-\u001f\u007f]/u.test(value)) return;
  const segments: string[] = [];
  for (const segment of value.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (!segments.length) return;
      segments.pop();
    } else segments.push(segment);
  }
  const top = segments[0]?.toLowerCase();
  if (top === '.gtd' || (segments.length === 1 && (top === contextsFile || collectionFiles.some((file) => file === top)))) return;
  if (segments.length || directory) return segments.join('/');
}

/** Serializes a native path without treating literal percent sequences as escapes. */
export function fileLinkForPath(value: string): string | undefined {
  const path = normalizeAttachmentPath(value);
  return path === undefined || /^\s|\s$/u.test(path) ? undefined : encodeMetadataValue('file', path);
}

/** Normalizes an existing `file:` value, decoding it once. */
export function linkablePath(value: string): string | undefined {
  const path = attachmentPath(value);
  return path === undefined ? undefined : fileLinkForPath(path);
}

export function importName(name: string) {
  return name.trim().replace(/[\s\\/:\u0000-\u001f\u007f]+/gu, '-').replace(/^\.+$/u, '') || 'attachment';
}

export function availableAttachmentPath(path: string, occupied: ReadonlySet<string>) {
  const [folder, filename] = [path.slice(0, path.lastIndexOf('/') + 1), path.slice(path.lastIndexOf('/') + 1)];
  const dot = filename.lastIndexOf('.');
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  const extension = dot > 0 ? filename.slice(dot) : '';
  let candidate = path;
  for (let suffix = 2; occupied.has(candidate); suffix++) candidate = `${folder}${stem}-${suffix}${extension}`;
  return candidate;
}

/**
 * A queued upload saved before 0.1.8 may hold a literal `%` that is not valid percent-encoding. It stays readable
 * so the journal still opens and the file still uploads; new links never take this form (BF-48).
 */
export function legacyUploadPath(path: string): string | undefined {
  if (!path.includes('%') || /\s/u.test(path)) return;
  try { decodeURIComponent(path); return; } catch { return normalizeAttachmentPath(path); }
}

export function isAttachmentUpload(value: unknown): value is AttachmentUpload {
  const upload = value as AttachmentUpload | null;
  return !!upload && typeof upload.id === 'string' && /^[a-f\d-]{36}$/u.test(upload.id) &&
    typeof upload.path === 'string' && (linkablePath(upload.path) === upload.path ||
      legacyUploadPath(upload.path) === upload.path) &&
    (upload.state === 'queued' || upload.state === 'attempted' || upload.state === 'collision');
}
