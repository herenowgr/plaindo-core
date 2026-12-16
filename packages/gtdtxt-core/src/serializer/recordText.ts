// SPDX-License-Identifier: BSD-3-Clause
import { metadataToken } from '../parser/tokens.ts';

export const archiveFields = new Set(['pri', 'status', 'from']);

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
