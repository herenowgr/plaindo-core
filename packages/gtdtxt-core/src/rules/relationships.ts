// SPDX-License-Identifier: MIT
import type { LocatedRecord } from '../models/collection.ts';
import type { CollectionFile } from '../models/document.ts';

export function recordKey(row: Pick<LocatedRecord, 'file' | 'line'>): string {
  return `${row.file}:${row.line}`;
}

export function metadataValues({ record }: Pick<LocatedRecord, 'record'>, key: string): string[] {
  return record.metadata.filter((field) => field.key === key).map((field) => field.value);
}

export function dependencyIds(row: LocatedRecord): string[] {
  return metadataValues(row, 'after').flatMap((value) => value.split(','));
}

export function horizonLevel(row: Pick<LocatedRecord, 'file' | 'record'>): number | undefined {
  if (row.file !== 'horizons.txt') return;
  const [level, ...extra] = metadataValues(row, 'h');
  if (!extra.length && /^[2-5]$/u.test(level ?? '')) return Number(level);
}

export function horizonLinks(records: readonly LocatedRecord[], row: LocatedRecord) {
  const level = horizonLevel(row);
  const identities = indexIdentities(records);
  if (row.file === 'projects.txt' && row.record.status === 'open') {
    const [id, ...extra] = metadataValues(row, 'area');
    const target = id && validRecordId(id) && !extra.length ? identities.resolve(id) : undefined;
    return { area: target && horizonLevel(target) === 2 ? target : undefined };
  }
  const [id, ...extra] = metadataValues(row, 'parent');
  const target = level && id && validRecordId(id) && !extra.length ? identities.resolve(id) : undefined;
  const higher = target && horizonLevel(target);
  return { level, parent: level && higher && higher > level ? target : undefined };
}

export function indexIdentities(records: readonly LocatedRecord[]) {
  const rowsById = new Map<string, LocatedRecord[]>();
  const idValues = new Map<string, string[]>();
  const referenced = new Set<string>();
  for (const row of records) {
    const values = metadataValues(row, 'id');
    idValues.set(recordKey(row), values);
    for (const id of [...dependencyIds(row), ...metadataValues(row, 'parent'), ...metadataValues(row, 'area')]) {
      referenced.add(id);
    }
    for (const id of new Set(values)) {
      const rows = rowsById.get(id) ?? [];
      rows.push(row);
      rowsById.set(id, rows);
    }
  }

  function resolve(id: string) {
    const rows = rowsById.get(id);
    return rows?.length === 1 && idValues.get(recordKey(rows[0]))?.length === 1 ? rows[0] : undefined;
  }

  function issue(row: LocatedRecord): string | undefined {
    const ids = idValues.get(recordKey(row)) ?? [];
    if (ids.length > 1) return 'Multiple IDs on this record';
    const [id] = ids;
    if (id && rowsById.get(id)!.length > 1) return `Duplicate ID: ${id}`;
  }

  return {
    resolve, issue, has: (id: string) => rowsById.has(id),
    isReserved: (id: string) => rowsById.has(id) || referenced.has(id),
  };
}

type Graph = Map<string, Set<string>>;

function cycleMembers(graph: Graph): Set<string> {
  const finished: string[] = [];
  const seen = new Set<string>();
  const incoming: Graph = new Map([...graph.keys()].map((key) => [key, new Set<string>()]));
  for (const [source, targets] of graph) {
    for (const target of targets) incoming.get(target)?.add(source);
  }
  for (const root of graph.keys()) {
    if (seen.has(root)) continue;
    seen.add(root);
    const stack = [{ key: root, edges: graph.get(root)!.values() }];
    while (stack.length) {
      const frame = stack.at(-1)!;
      const next = frame.edges.next();
      if (next.done) {
        finished.push(frame.key);
        stack.pop();
      } else if (!seen.has(next.value) && graph.has(next.value)) {
        seen.add(next.value);
        stack.push({ key: next.value, edges: graph.get(next.value)!.values() });
      }
    }
  }
  const cycles = new Set<string>();
  seen.clear();
  for (const root of finished.reverse()) {
    if (seen.has(root)) continue;
    const component = [root];
    seen.add(root);
    for (const node of component) {
      for (const source of incoming.get(node) ?? []) {
        if (seen.has(source)) continue;
        seen.add(source);
        component.push(source);
      }
    }
    if (component.length > 1 || graph.get(root)?.has(root)) {
      for (const node of component) cycles.add(node);
    }
  }
  return cycles;
}

export function analyzeRelationships(records: readonly LocatedRecord[]) {
  const identities = indexIdentities(records);
  const actions = records.filter((row) => row.file === 'todo.txt' && row.record.status === 'open');
  const projects = records.filter((row) => row.file === 'projects.txt' && row.record.status === 'open');
  const projectTags = new Map<string, LocatedRecord[]>();
  for (const project of projects) {
    const [tag] = project.record.projects;
    if (!tag || project.record.projects.length !== 1) continue;
    const matches = projectTags.get(tag) ?? [];
    matches.push(project);
    projectTags.set(tag, matches);
  }
  const parentOf = new Map<string, LocatedRecord>();
  const childrenOf = new Map<string, LocatedRecord[]>();
  const parentIssues = new Map<string, string>();
  for (const action of actions) {
    const key = recordKey(action);
    const parents = metadataValues(action, 'parent');
    if (parents.length === 0) continue;
    const parent = parents.length === 1 && validRecordId(parents[0]) ? identities.resolve(parents[0]) : undefined;
    if (!parent || parent.file !== 'todo.txt' || parent.record.status !== 'open') {
      // A missing, closed or ambiguous parent is a warning, not a block: the
      // subtask stays available and the user can remove the link in one step.
      parentIssues.set(key, parents.length > 1 ? 'Multiple parent links' : `Parent action not open: ${parents[0]}`);
      continue;
    }
    parentOf.set(key, parent);
    const parentKey = recordKey(parent);
    const children = childrenOf.get(parentKey) ?? [];
    children.push(action);
    childrenOf.set(parentKey, children);
  }
  const parentGraph: Graph = new Map(actions.map((row) => {
    const key = recordKey(row);
    const parent = parentOf.get(key);
    return [key, new Set(parent ? [recordKey(parent)] : [])];
  }));
  const parentCycles = cycleMembers(parentGraph);

  function* lineage(row: LocatedRecord) {
    const visited = new Set<string>();
    let current: LocatedRecord | undefined = row;
    while (current && !visited.has(recordKey(current))) {
      const key = recordKey(current);
      visited.add(key);
      yield current;
      current = parentOf.get(key);
    }
  }

  function projectsFor(row: LocatedRecord): LocatedRecord[] {
    if (row.file === 'todo.txt' && row.record.projects.length !== 1) return [];
    return [...new Set(row.record.projects)].flatMap((tag) => {
      const matches = projectTags.get(tag);
      return matches?.length === 1 ? matches : [];
    });
  }

  function projectWarning(row: LocatedRecord): string | undefined {
    if (row.file === 'todo.txt' && row.record.projects.length > 1) return 'Multiple project tags on this action';
    const shared = row.record.projects.find((tag) => (projectTags.get(tag)?.length ?? 0) > 1);
    if (shared) return `Multiple active projects use +${shared}`;
  }

  /** True when `row` is a subtask (at any depth) of `ancestor`. */
  function isDescendantOf(row: LocatedRecord, ancestor: LocatedRecord): boolean {
    const ancestorKey = recordKey(ancestor);
    for (const current of lineage(row)) {
      if (current !== row && recordKey(current) === ancestorKey) return true;
    }
    return false;
  }

  /**
   * Prerequisites that `row` inherits from `ancestor` (or its own, when they are
   * the same record). A parent that waits for one of its own subtasks does not
   * pass that wait on to its subtasks: the protocol only blocks the parent.
   */
  function inheritedDependencyIds(row: LocatedRecord, ancestor: LocatedRecord): string[] {
    const ids = dependencyIds(ancestor);
    if (row === ancestor) return ids;
    return ids.filter((id) => {
      const target = identities.resolve(id);
      return !target || !isDescendantOf(target, ancestor);
    });
  }

  const graph: Graph = new Map();
  for (const row of [...actions, ...projects]) {
    const key = recordKey(row);
    const targets = new Set<string>();
    for (const current of lineage(row)) {
      for (const id of inheritedDependencyIds(row, current)) {
        const target = identities.resolve(id);
        if (target?.record.status === 'open') targets.add(recordKey(target));
      }
      if (current.file === 'todo.txt') {
        for (const project of projectsFor(current)) targets.add(recordKey(project));
      }
    }
    for (const child of childrenOf.get(key) ?? []) targets.add(recordKey(child));
    graph.set(key, targets);
  }
  const dependencyCycles = cycleMembers(graph);

  return { identities, lineage, projectsFor, projectWarning, inheritedDependencyIds, isDescendantOf, parentIssues, parentCycles, dependencyCycles, childrenOf, parentOf };
}

type Selection = Pick<LocatedRecord, 'file' | 'line' | 'raw'>;

/**
 * Finds the record the user opened, even if a sync moved it to another line.
 * The record must still have the same text and be the only such line in its file.
 */
export function locateSelection<T extends LocatedRecord>(records: readonly T[], selection: Selection): T | undefined {
  const key = recordKey(selection);
  const exact = records.find((row) => recordKey(row) === key);
  if (exact?.raw === selection.raw) return exact;
  const moved = records.filter((row) => row.file === selection.file && row.raw === selection.raw);
  return moved.length === 1 ? moved[0] : undefined;
}

const idPrefixes: Partial<Record<CollectionFile, string>> = {
  'todo.txt': 't',
  'projects.txt': 'p',
  'waitingfor.txt': 'w',
  'horizons.txt': 'h',
};

export function validRecordId(id: string): boolean {
  return /^[tpwh][0-9]+$/u.test(id);
}

export function validNewRecordId(id: string, file: CollectionFile): boolean {
  return validRecordId(id) && id[0] === idPrefixes[file];
}

export function newRecordId(taken: (id: string) => boolean, file: CollectionFile = 'todo.txt'): string {
  const prefix = idPrefixes[file];
  if (!prefix) throw new Error('This list cannot assign new IDs.');
  const number = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(number);
    const id = `${prefix}${number[0]}`;
    if (!taken(id)) return id;
  }
}
