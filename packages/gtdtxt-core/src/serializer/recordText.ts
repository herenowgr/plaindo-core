// SPDX-License-Identifier: MIT
import { metadataToken } from '../parser/tokens.ts';
import type { GtdRecord } from '../models/document.ts';

export const archiveFields = new Set(['status', 'from']);

export function rewriteTokens(raw: string, change: (token: string) => string | null): string {
  return raw.replace(/(\s*)(\S+)/gu, (match, spaces: string, token: string) => {
    const updated = change(token);
    return updated === token ? match : updated === null ? '' : spaces + updated;
  });
}

export function omitMetadata(raw: string, fields: ReadonlySet<string>): string {
  return rewriteTokens(raw, (token) => {
    const metadata = metadataToken(token);
    return metadata && fields.has(metadata.key) ? null : token;
  });
}

export function stripPrefix(raw: string, prefix: readonly (string | undefined)[]): string {
  let rest = raw.trimStart();
  for (const token of prefix) {
    if (token) rest = rest.slice(token.length).trimStart();
  }
  return rest;
}

export function recordBody(raw: string, record: GtdRecord): string {
  return stripPrefix(raw, [
    record.status === 'open' ? undefined : 'x',
    record.priority && `(${record.priority})`,
    record.closureDate ?? record.invalidLeadingDates?.closureDate,
    record.creationDate ?? record.invalidLeadingDates?.creationDate,
  ]);
}
