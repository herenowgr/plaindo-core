// SPDX-License-Identifier: BSD-3-Clause
import { parseDocument } from '../parser/parseDocument.ts';
import { isEnergyContext } from '../rules/energy.ts';

export function isSavedContext(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !/\s|[\u0000-\u001f\u007f]/u.test(value) && !isEnergyContext(value);
}

export function contextNames(text: string): string[] {
  return parseDocument(text).lines.flatMap(({ record }) => record?.contexts.filter(isSavedContext) ?? []);
}

export function uniqueContexts(names: readonly string[]): string[] {
  return [...new Set(names.filter(isSavedContext))];
}

// contexts.txt is an optional helper file (GTD.txt considerations). Lines that
// are not a saved context (energy tags, comments, notes) are ignored and kept.
function contextLine(line: string): string | undefined {
  const value = line.trim();
  return value.startsWith('@') && isSavedContext(value.slice(1)) ? value.slice(1) : undefined;
}

export function readContexts(text: string): string[] {
  return uniqueContexts(text.split(/\r\n|\n|\r/u).flatMap((line) => contextLine(line) ?? []));
}

/** Adds and removes context lines and leaves every other line and line ending as it was. */
export function updateContextsText(text: string, add: readonly string[], remove: ReadonlySet<string>): string {
  const ending = /\r\n/u.exec(text)?.[0] ?? (text.includes('\r') && !text.includes('\n') ? '\r' : '\n');
  const lines = text.split(/(\r\n|\n|\r)/u);
  let kept = '';
  for (let index = 0; index < lines.length; index += 2) {
    const name = contextLine(lines[index]);
    const separator = lines[index + 1] ?? '';
    if (name && remove.has(name)) continue;
    kept += lines[index] + separator;
  }
  if (!add.length) return kept;
  if (kept && !/(\r\n|\n|\r)$/u.test(kept)) kept += ending;
  return kept + add.map((name) => `@${name}${ending}`).join('');
}
