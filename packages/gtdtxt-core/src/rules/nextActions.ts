// SPDX-License-Identifier: MIT
import type { LocatedRecord } from '../models/collection.ts';
import { isCalendarDate } from '../models/collection.ts';
import { listNames } from '../models/document.ts';
import type { CollectionFile } from '../models/document.ts';
import { analyzeRelationships, dependencyIds, metadataValues, recordKey, validRecordId } from './relationships.ts';

export { metadataValues } from './relationships.ts';

export type AvailabilityOptions = { unconfirmedLists?: readonly CollectionFile[] };

export function dependencyRules(records: readonly LocatedRecord[], { unconfirmedLists = [] }: AvailabilityOptions = {}) {
  const graph = analyzeRelationships(records);

  function dependencyBlock(row: LocatedRecord, heir: LocatedRecord = row): string | undefined {
    const key = recordKey(row);
    if (graph.dependencyCycles.has(key) && heir === row) return 'Circular dependency';
    // Several after: fields add up: the record waits for every listed prerequisite.
    const ids = graph.inheritedDependencyIds(heir, row);
    const invalidId = ids.find((id) => !validRecordId(id));
    if (invalidId !== undefined) return invalidId ? `Invalid prerequisite ID: ${invalidId}` : 'Invalid prerequisite: empty ID';
    for (const id of ids) {
      const target = graph.identities.resolve(id);
      if (!target) {
        if (graph.identities.has(id)) return `Ambiguous prerequisite ID: ${id}`;
        if (unconfirmedLists.length) return `Unconfirmed prerequisite: ${id}`;
        // A prerequisite that no longer exists counts as satisfied; the record shows a warning (User 0, 2026-12-12).
        continue;
      }
      if (target.record.status === 'completed') continue;
      const name = target.record.description || id;
      const source = target.file === row.file ? '' : ` (in ${listNames[target.file]})`;
      if (target.record.status === 'cancelled') return `Cancelled prerequisite: “${name}”${source}`;
      return `Blocked by “${name}”${source}`;
    }
  }

  function relationshipIssue(row: LocatedRecord): string | undefined {
    const key = recordKey(row);
    return graph.identities.issue(row) ??
      (graph.parentCycles.has(key) ? 'Circular parent relationship' : undefined) ??
      (graph.dependencyCycles.has(key) ? 'Circular dependency' : undefined);
  }

  function projectReason(row: LocatedRecord) {
    return relationshipIssue(row) ?? dependencyBlock(row);
  }

  function projectDependency(row: LocatedRecord, reasonFor: typeof dependencyBlock) {
    for (const project of graph.projectsFor(row)) {
      const reason = reasonFor(project);
      if (reason) return `Blocked project: +${project.record.projects[0]} · ${reason}`;
    }
  }

  function completionBlock(row: LocatedRecord): string | undefined {
    for (const current of graph.lineage(row)) {
      const reason = dependencyBlock(current, row) ??
        (current.file !== 'projects.txt' ? projectDependency(current, dependencyBlock) : undefined);
      if (reason) return reason;
    }
  }

  /** This record's own after: IDs that no record has any more. */
  function missingPrerequisites(row: LocatedRecord) {
    if (unconfirmedLists.length) return [];
    return [...new Set(dependencyIds(row))].filter((id) => validRecordId(id) && !graph.identities.has(id));
  }

  return { graph, dependencyBlock, relationshipIssue, projectReason, projectDependency, completionBlock, missingPrerequisites };
}

export function actionViews(records: readonly LocatedRecord[], today: string, options?: AvailabilityOptions) {
  const { graph, dependencyBlock, relationshipIssue, projectReason, projectDependency, completionBlock, missingPrerequisites } = dependencyRules(records, options);
  const actions = records.filter((row) => row.file === 'todo.txt' && row.record.status === 'open');

  function blockReason(row: LocatedRecord): string | undefined {
    const trail = [...graph.lineage(row)];
    for (const current of trail) {
      const problem = relationshipIssue(current);
      if (problem) return current === row ? problem : `Parent: ${problem}`;
    }
    for (const current of trail) {
      const thresholds = metadataValues(current, 't');
      // An unclear start date keeps the action hidden rather than showing it early (User 0, 2026-12-13).
      if (thresholds.length > 1) return `More than one start date: ${thresholds.join(', ')}`;
      if (thresholds.some((date) => !isCalendarDate(date))) return `Start date does not exist: ${thresholds[0]}`;
      if (thresholds[0] > today) return `Starts ${thresholds[0]}`;
      const unmet = dependencyBlock(current, row);
      if (unmet) return unmet;
      const project = projectDependency(current, projectReason);
      if (project) return project;
    }
    if (graph.childrenOf.get(recordKey(row))?.length) return 'Open subtasks';
  }

  const all = actions.map((row) => {
    const key = recordKey(row);
    const parent = graph.parentCycles.has(key) ? undefined : graph.parentOf.get(key);
    return {
      ...row, reason: blockReason(row), completionBlock: completionBlock(row),
      missingPrerequisites: missingPrerequisites(row),
      warning: row.record.relationshipWarning ?? graph.projectWarning(row) ?? graph.parentIssues.get(key) ?? (missingPrerequisites(row).length
        ? `Prerequisite no longer exists: ${missingPrerequisites(row).join(', ')}` : undefined),
      parent: parent && { key: recordKey(parent), title: parent.record.description || parent.raw },
    };
  });
  return {
    all,
    next: all.filter((row) => !row.reason),
    projectReason,
    projectsFor: graph.projectsFor,
    completionBlock,
    issue: graph.identities.issue,
    childrenOf: graph.childrenOf,
  };
}

export function projectDetails(
  project: LocatedRecord,
  records: readonly LocatedRecord[],
  views: ReturnType<typeof actionViews>,
) {
  const [tag] = project.record.projects;
  const belongs = (row: LocatedRecord) => views.projectsFor(row).some((candidate) => recordKey(candidate) === recordKey(project));
  const actions = views.all.filter(belongs);
  const available = actions.filter((row) => !row.reason);
  const waiting = records.filter((row) => row.file === 'waitingfor.txt' && row.record.status === 'open' && belongs(row))
    .map((row) => ({ ...row, completionBlock: views.completionBlock(row) }));
  return {
    tag,
    available,
    blocked: actions.filter((row) => row.reason),
    waiting,
    needsAttention: available.length === 0 && waiting.length === 0,
    reason: views.projectReason(project),
  };
}
