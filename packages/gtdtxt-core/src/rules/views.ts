// SPDX-License-Identifier: BSD-3-Clause
import type { LocatedRecord } from '../models/collection.ts';
import { isCalendarDate } from '../models/collection.ts';
import { collectionFiles } from '../models/document.ts';
import type { CollectionFile } from '../models/document.ts';
import { energyLevels } from './energy.ts';
import type { EnergyContext } from './energy.ts';
import { actionViews } from './nextActions.ts';
import { metadataValues, recordKey } from './relationships.ts';
import { foldSearchText, searchTerms } from './searchText.ts';

export const sortOptions = {
  default: 'List default', file: 'File order', priority: 'Priority', due: 'Due date',
  creation: 'Creation date', estimate: 'Estimated duration', energy: 'Energy required', alphabetical: 'Alphabetical',
} as const;
export const dueOptions = {
  today: 'Today', tomorrow: 'Tomorrow', week: 'Next 7 days', overdue: 'Overdue', range: 'Date range',
} as const;
// Order is the picker order. Keys are stored in the views file, so never rename or remove one.
export const viewIcons = {
  list: 'List', layers: 'Layers', star: 'Star', bolt: 'Lightning', target: 'Target', flag: 'Flag',
  clock: 'Clock', hourglass: 'Hourglass', calendar: 'Calendar', inbox: 'Inbox', briefcase: 'Work', home: 'Home',
  user: 'Person', phone: 'Phone', mail: 'Mail', cart: 'Shopping', car: 'Car', book: 'Book',
  lightbulb: 'Idea', heart: 'Heart',
} as const;
// Each color has a light and a dark value with at least 4.5:1 contrast on every surface (views.css).
export const viewColors = {
  petrol: 'Petrol', blue: 'Blue', violet: 'Violet', pink: 'Pink', red: 'Red',
  orange: 'Orange', gold: 'Gold', green: 'Green', brown: 'Brown', slate: 'Slate',
} as const;

export type ViewFilters = {
  sources?: CollectionFile[];
  availableOnly?: boolean;
  query?: string;
  context?: string;
  project?: string;
  priority?: string;
  maxEstimate?: number;
  energy?: EnergyContext;
  due?: keyof typeof dueOptions;
  from?: string;
  to?: string;
  archiveSource?: Exclude<CollectionFile, 'done.txt'>;
  archiveStatus?: 'completed' | 'cancelled';
  sort?: keyof typeof sortOptions;
};

export type CustomView = {
  id: string;
  name: string;
  icon: keyof typeof viewIcons;
  color: keyof typeof viewColors;
  pinned: boolean;
  filters: ViewFilters;
};

const priorities = /^[A-Z]$/u;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function estimate(row: LocatedRecord) {
  const [value] = metadataValues(row, 'est');
  if (!value || !/^[1-9]\d*[mh]$/u.test(value)) return Infinity;
  return Number(value.slice(0, -1)) * (value.endsWith('h') ? 60 : 1);
}

export function dueDate(row: LocatedRecord) {
  // A duplicate or invalid due: never makes a record due or overdue (User 0, 2026-12-13).
  const dates = metadataValues(row, 'due');
  return dates.length === 1 && isCalendarDate(dates[0]) ? dates[0] : undefined;
}

export function dueDateWarning(row: LocatedRecord) {
  if (row.file === 'done.txt') return undefined;
  const dates = metadataValues(row, 'due');
  if (dates.length > 1) return `More than one due date: ${dates.join(', ')}`;
  if (dates.length === 1 && !isCalendarDate(dates[0])) return `Due date does not exist: ${dates[0]}`;
}

function offsetDate(date: string, days: number) {
  const result = new Date(`${date}T00:00:00Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

function matchesDate(row: LocatedRecord, filters: ViewFilters, today: string) {
  if (!filters.due) return true;
  const due = dueDate(row);
  if (!due) return false;
  switch (filters.due) {
    case 'today': return due === today;
    case 'tomorrow': return due === offsetDate(today, 1);
    case 'week': return today <= due && due <= offsetDate(today, 6);
    case 'overdue': return row.record.status === 'open' && due < today;
    case 'range': return (!filters.from || due >= filters.from) && (!filters.to || due <= filters.to);
  }
}

function energyRank(row: LocatedRecord) {
  for (let index = energyLevels.length - 1; index >= 0; index--) {
    if (row.record.contexts.includes(energyLevels[index].context)) return index;
  }
  return energyLevels.length;
}

export function selectViewRows<T extends LocatedRecord>(rows: readonly T[], filters: ViewFilters, today: string): T[] {
  const terms = searchTerms(filters.query ?? '');
  const available = filters.availableOnly ? new Set(actionViews([...rows], today).next.map(recordKey)) : undefined;
  const selected = rows.filter((row) => {
    const { record } = row;
    const searchable = terms.length ? foldSearchText(row.raw) : '';
    return (!filters.sources?.length || filters.sources.includes(row.file)) &&
      (!available || available.has(recordKey(row))) &&
      (!filters.context || record.contexts.includes(filters.context)) &&
      (!filters.energy || record.contexts.includes(filters.energy)) &&
      (!filters.project || record.projects.includes(filters.project)) &&
      (!filters.priority || (record.priority ?? metadataValues(row, 'pri')[0]) === filters.priority) &&
      (!filters.maxEstimate || estimate(row) <= filters.maxEstimate) &&
      (!filters.archiveStatus || record.status === filters.archiveStatus) &&
      (!filters.archiveSource || (record.status !== 'open' && (metadataValues(row, 'from')[0] ?? 'todo') === filters.archiveSource.slice(0, -4))) &&
      matchesDate(row, filters, today) && terms.every((term) => searchable.includes(term));
  });
  switch (filters.sort) {
    case 'file': return selected.sort((a, b) => collectionFiles.indexOf(a.file) - collectionFiles.indexOf(b.file) || a.line - b.line);
    case 'priority': return selected.sort((a, b) => collator.compare(a.record.priority ?? metadataValues(a, 'pri')[0] ?? '\uffff',
      b.record.priority ?? metadataValues(b, 'pri')[0] ?? '\uffff'));
    case 'due': return selected.sort((a, b) => collator.compare(dueDate(a) ?? '9999-99-99', dueDate(b) ?? '9999-99-99'));
    case 'creation': return selected.sort((a, b) => collator.compare(a.record.creationDate ?? '9999-99-99', b.record.creationDate ?? '9999-99-99'));
    case 'estimate': return selected.sort((a, b) => estimate(a) - estimate(b));
    case 'energy': return selected.sort((a, b) => energyRank(a) - energyRank(b));
    case 'alphabetical': return selected.sort((a, b) => collator.compare(a.record.description, b.record.description));
    default: return selected;
  }
}

export function isViewSort(value: unknown): value is NonNullable<ViewFilters['sort']> {
  return typeof value === 'string' && Object.hasOwn(sortOptions, value);
}

function validFilters(value: unknown): value is ViewFilters {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const filters = value as ViewFilters;
  return (filters.sources === undefined || (Array.isArray(filters.sources) && filters.sources.every((file) => collectionFiles.includes(file)))) &&
    (filters.availableOnly === undefined || typeof filters.availableOnly === 'boolean') &&
    [filters.query, filters.context, filters.project].every((field) => field === undefined || typeof field === 'string') &&
    (filters.energy === undefined || energyLevels.some(({ context }) => context === filters.energy)) &&
    (filters.priority === undefined || (typeof filters.priority === 'string' && priorities.test(filters.priority))) &&
    (filters.maxEstimate === undefined || (Number.isSafeInteger(filters.maxEstimate) && filters.maxEstimate > 0)) &&
    (filters.due === undefined || (typeof filters.due === 'string' && Object.hasOwn(dueOptions, filters.due))) &&
    [filters.from, filters.to].every((field) => field === undefined || (typeof field === 'string' && isCalendarDate(field))) &&
    (filters.archiveStatus === undefined || filters.archiveStatus === 'completed' || filters.archiveStatus === 'cancelled') &&
    (filters.archiveSource === undefined || collectionFiles.slice(0, -1).includes(filters.archiveSource)) &&
    (filters.sort === undefined || isViewSort(filters.sort));
}

export function isCustomViews(value: unknown): value is CustomView[] {
  return Array.isArray(value) && value.every((view: CustomView) => view &&
    typeof view.id === 'string' && !!view.id && typeof view.name === 'string' && !!view.name.trim() &&
    typeof view.pinned === 'boolean' && typeof view.icon === 'string' && Object.hasOwn(viewIcons, view.icon) &&
    typeof view.color === 'string' && Object.hasOwn(viewColors, view.color) && validFilters(view.filters)) &&
    new Set(value.map(({ id }) => id)).size === value.length;
}
