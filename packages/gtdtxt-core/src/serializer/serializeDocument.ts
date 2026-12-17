// SPDX-License-Identifier: MIT
import type { GtdDocument } from '../models/document.ts';

export function serializeDocument(document: GtdDocument): string {
  return document.bom + document.lines.map((line) => line.raw + line.ending).join('');
}
