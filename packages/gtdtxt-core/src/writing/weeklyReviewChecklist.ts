// SPDX-License-Identifier: BSD-3-Clause
import { uncheckAll } from '../models/checklists.ts';
import type { weeklyReview } from '../models/weeklyReview.ts';

type Review = NonNullable<ReturnType<typeof weeklyReview>>;
type TextResponse = { status: number; text?: string; etag?: string };
type TextCondition = { etag: string } | { create: true };
export type WeeklyChecklistFiles = {
  readText(path: string): Promise<TextResponse>;
  writeText(path: string, text: string, condition: TextCondition): Promise<TextResponse>;
  readChecklist(path: string): Promise<{ text: string; etag: string } | null>;
};

type ResetReceipt = { path: string; status: 'done' } | { path: string; status: 'pending'; source: string; target: string };
const strongRevision = (value: unknown): value is string => typeof value === 'string' && /^"[^"\r\n]*"$/u.test(value);

export function weeklyChecklistReceiptPath(review: Review) {
  return `.gtd/weekly-review-${review.run}.json`;
}

export function decodeWeeklyChecklistReceipt(text: string, path: string): ResetReceipt {
  const value = JSON.parse(text) as ResetReceipt;
  if (value?.path === path && (value.status === 'done' ||
      value.status === 'pending' && strongRevision(value.source) && typeof value.target === 'string')) return value;
  throw new Error('The Weekly Review reset could not be verified.');
}

/** Reopening an occurrence can only retry the same conditional reset, never reset a newer file version. */
export async function prepareWeeklyChecklist(files: WeeklyChecklistFiles, review: Review) {
  if (!review.reset) return;
  const receiptPath = weeklyChecklistReceiptPath(review);
  const done = JSON.stringify({ path: review.path, status: 'done' });
  for (let attempt = 0; attempt < 4; attempt++) {
    const receipt = await files.readText(receiptPath);
    if (receipt.status === 404) {
      const current = await files.readChecklist(review.path);
      if (!current) return;
      const target = uncheckAll(current.text);
      const response = await files.writeText(receiptPath, target === current.text ? done
        : JSON.stringify({ path: review.path, status: 'pending', source: current.etag, target }), { create: true });
      if (response.status === 412) continue;
      if (response.status < 200 || response.status >= 300) break;
      if (target === current.text) return;
      continue;
    }
    if (receipt.status !== 200 || !strongRevision(receipt.etag) || receipt.text === undefined) break;
    const state = decodeWeeklyChecklistReceipt(receipt.text, review.path);
    if (state.status === 'done') return;
    const current = await files.readChecklist(review.path);
    if (!current) return;
    const changed = current.text !== state.target && current.etag !== state.source;
    if (current.text !== state.target && current.etag === state.source) {
      // Receipts may be exchanged with another client. Authorize only unchecking
      // this exact source version, never arbitrary content from a receipt.
      if (state.target !== uncheckAll(current.text)) throw new Error('The Weekly Review reset could not be verified.');
      const written = await files.writeText(review.path, state.target, { etag: state.source });
      if (written.status === 412) continue;
      if (written.status < 200 || written.status >= 300) break;
    }
    const saved = await files.writeText(receiptPath, done, { etag: receipt.etag });
    if (saved.status === 412) continue;
    if (saved.status >= 200 && saved.status < 300) {
      return changed ? 'The checklist changed during the reset. Its latest checks were kept.' : undefined;
    }
    break;
  }
  throw new Error('Could not prepare the Weekly Review checklist. Try again.');
}
