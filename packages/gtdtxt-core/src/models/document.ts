// SPDX-License-Identifier: BSD-3-Clause
export const collectionFiles = [
  'inbox.txt',
  'todo.txt',
  'projects.txt',
  'waitingfor.txt',
  'somedaymaybe.txt',
  'ticklers.txt',
  'reference.txt',
  'horizons.txt',
  'done.txt',
] as const;

export type CollectionFile = (typeof collectionFiles)[number];
export const contextsFile = 'contexts.txt';
export const listNames: Record<CollectionFile, string> = {
  'inbox.txt': 'Inbox',
  'todo.txt': 'Actions',
  'projects.txt': 'Projects',
  'waitingfor.txt': 'Waiting For',
  'somedaymaybe.txt': 'Someday / Maybe',
  'ticklers.txt': 'Ticklers',
  'reference.txt': 'Reference',
  'horizons.txt': 'Horizons',
  'done.txt': 'Archive',
};
export type LineEnding = '' | '\n' | '\r\n' | '\r';
export type RecordStatus = 'open' | 'completed' | 'cancelled';

export interface Metadata {
  key: string;
  value: string;
}

export interface GtdRecord {
  status: RecordStatus;
  priority?: string;
  creationDate?: string;
  closureDate?: string;
  description: string;
  projects: string[];
  contexts: string[];
  metadata: Metadata[];
}

export interface GtdLine {
  readonly raw: string;
  readonly ending: LineEnding;
  readonly record: GtdRecord | null;
}

export interface GtdDocument {
  bom: '' | '\uFEFF';
  lines: GtdLine[];
}
