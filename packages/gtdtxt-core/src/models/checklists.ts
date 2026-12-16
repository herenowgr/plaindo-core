// SPDX-License-Identifier: BSD-3-Clause
/**
 * Checklists (GTD.txt "Optional checklists"): plain files in `checklists/`, one item per line.
 * A line that starts with lowercase `x ` is a checked item. Blank lines and lines with only
 * spaces or tabs are not items. Checking and unchecking change only that prefix, so every
 * other byte of the file, line endings included, stays as it was.
 */

export const checklistFolder = 'checklists';
export const templateFolder = 'checklists/templates';

export type ChecklistItem = { line: number; text: string; checked: boolean };
export type ChecklistEntry = { kind: 'item'; item: ChecklistItem } | { kind: 'gap' };

const blank = /^[ \t]*\r?$/u;

function lines(text: string) {
  return text.split('\n');
}

/** Text of a line without its `\r` and without the `x ` prefix. */
function itemText(line: string) {
  const plain = line.endsWith('\r') ? line.slice(0, -1) : line;
  return plain.startsWith('x ') ? plain.slice(2) : plain;
}

export function checklistItems(text: string): ChecklistItem[] {
  return lines(text).flatMap((line, index) => blank.test(line) ? [] :
    [{ line: index, text: itemText(line), checked: line.startsWith('x ') }]);
}

/** Items in file order, with one gap where blank lines separate two groups of items. */
export function checklistEntries(text: string): ChecklistEntry[] {
  const entries: ChecklistEntry[] = [];
  let gap = false;
  for (const [index, line] of lines(text).entries()) {
    if (blank.test(line)) { gap = true; continue; }
    if (gap && entries.length) entries.push({ kind: 'gap' });
    gap = false;
    entries.push({ kind: 'item', item: { line: index, text: itemText(line), checked: line.startsWith('x ') } });
  }
  return entries;
}

function setPrefix(line: string, checked: boolean) {
  if (line.startsWith('x ') === checked) return line;
  return checked ? `x ${line}` : line.slice(2);
}

/** Checks or unchecks the item on `line`. Returns the text unchanged if that line is not an item. */
export function setChecked(text: string, line: number, checked: boolean) {
  const all = lines(text);
  if (line < 0 || line >= all.length || blank.test(all[line])) return text;
  all[line] = setPrefix(all[line], checked);
  return all.join('\n');
}

export function uncheckAll(text: string) {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  return bom + lines(text.slice(bom.length)).map((line) => blank.test(line) ? line : setPrefix(line, false)).join('\n');
}

/** A copy of a template for use: the same lines, with no item checked. */
export const templateCopy = uncheckAll;

/** A user-authored template removes every leading check marker. */
export function uncheckedTemplateText(text: string): string {
  return text.replace(/^(?:x )+/gm, '');
}

/** Appends one unchecked item, preserving the existing text and its final newline convention. */
export function appendChecklistItem(text: string, value: string) {
  const item = value.startsWith('x ') ? ` ${value}` : value;
  if (!text || text === '\uFEFF') return text + item;
  const ending = text.match(/\r?\n/u)?.[0] ?? '\n';
  return text.endsWith('\n') ? text + item + ending : text + ending + item;
}

/**
 * Applies a check made on an older version of the file to a newer one. The item is found by its
 * text: at the same line if it is still there, otherwise at the only line with that text.
 * Returns undefined when the item cannot be found without guessing.
 */
export function reapplyCheck(previous: string, line: number, checked: boolean, current: string): string | undefined {
  const before = lines(previous)[line];
  if (before === undefined || blank.test(before)) return;
  const wanted = itemText(before);
  const now = lines(current);
  if (now[line] !== undefined && !blank.test(now[line]) && itemText(now[line]) === wanted) return setChecked(current, line, checked);
  const matches = now.flatMap((value, index) => !blank.test(value) && itemText(value) === wanted ? [index] : []);
  return matches.length === 1 ? setChecked(current, matches[0], checked) : undefined;
}

/** `checklists/<name>.txt` or `checklists/templates/<name>.txt`, with no other subfolders. */
export function isChecklistPath(path: string) {
  return /^checklists\/(?:templates\/)?[^/\\\u0000-\u001f\u007f]+\.txt$/u.test(path) && !/(^|\/)\.\.?(\/|$)/u.test(path);
}

export function isTemplatePath(path: string) {
  return isChecklistPath(path) && path.startsWith(`${templateFolder}/`);
}

export function checklistName(path: string) {
  return path.slice(path.lastIndexOf('/') + 1).replace(/\.txt$/u, '');
}

/** A whitespace-free file name for a checklist, or undefined if nothing usable is left. */
export function checklistFileName(name: string) {
  const cleaned = name.trim().replace(/\.txt$/iu, '').replace(/[\s\\/:\u0000-\u001f\u007f]+/gu, '-').replace(/^[.-]+|-+$/gu, '');
  return cleaned ? cleaned : undefined;
}

export function checklistPath(name: string) {
  const file = checklistFileName(name);
  return file && `${checklistFolder}/${file}.txt`;
}

/** The first unused path for a new checklist: `name`, then `name-2`, `name-3`… */
export function availableChecklistPath(name: string, taken: ReadonlySet<string>, folder: typeof checklistFolder | typeof templateFolder = checklistFolder) {
  const base = checklistFileName(name);
  if (!base) return;
  let candidate = `${folder}/${base}.txt`;
  for (let suffix = 2; taken.has(candidate); suffix++) candidate = `${folder}/${base}-${suffix}.txt`;
  return candidate;
}

export const weeklyReviewTemplate = [
  'Gather loose papers, notes and receipts into your Inbox',
  'Process your Inbox to zero',
  'Empty your head: write down anything still on your mind',
  '',
  'Review Next Actions: mark what is done and add follow-up steps',
  'Look back at last week in the calendar for anything left to do',
  'Look ahead at the coming weeks in the calendar and capture what they need',
  'Review Waiting For: follow up and mark what has arrived',
  'Review Projects: make sure each has a next action',
  'Review any other checklists you use',
  '',
  'Review Someday/Maybe: start what is ready, delete what no longer matters',
  'Capture any new ideas, even bold ones',
  '',
].join('\n');
