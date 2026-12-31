import type { DataFormat } from "../view/viewTypes";
import {
	pathAppend,
	pathRoot,
	pathToCanonicalId,
	pathToJsonPointer,
	ROOT_ID,
	type DataPath,
} from "../model/path";
import { classifyValue, type TreeNode } from "../model/tree";

export const MAX_EXPAND_ALL_DEPTH = 512;
export const MAX_EXPAND_ALL_IDS = 10_000;

export interface SearchResult {
	keyIds: Set<string>;
	valueIds: Set<string>;
	orderedIds: string[];
	ancestors: Set<string>;
	/** True when expansion/depth budgets stopped the traversal early. */
	partial: boolean;
}

export const EMPTY_SEARCH: SearchResult = {
	keyIds: new Set(),
	valueIds: new Set(),
	orderedIds: [],
	ancestors: new Set(),
	partial: false,
};

export const MAX_SEARCH_ROWS = 20_000;

export function defaultExpandedIds(value: unknown, format: DataFormat, depth: number): Set<string> {
	const ids = new Set<string>([ROOT_ID]);
	const seen = new WeakSet<object>();
	const visit = (current: unknown, path: DataPath, currentDepth: number): void => {
		if (currentDepth >= depth) return;
		const valueType = classifyValue(current);
		if (valueType !== "object" && valueType !== "array") return;
		ids.add(pathToCanonicalId(path));
		const container = current as object;
		if (seen.has(container)) return;
		seen.add(container);
		if (valueType === "array") {
			(current as unknown[]).forEach((child, index) =>
				visit(child, pathAppend(path, { type: "index", index }), currentDepth + 1),
			);
		} else {
			for (const [key, child] of Object.entries(current as Record<string, unknown>)) {
				visit(child, pathAppend(path, { type: "key", key }), currentDepth + 1);
			}
		}
	};
	visit(value, pathRoot(format), 0);
	return ids;
}

export function allExpandedIdsWithBudget(
	value: unknown,
	format: DataFormat,
): { ids: Set<string>; truncated: boolean } {
	const ids = new Set<string>([ROOT_ID]);
	const seen = new WeakSet<object>();
	const pending: Array<{ current: unknown; path: DataPath; depth: number }> = [
		{ current: value, path: pathRoot(format), depth: 0 },
	];
	let truncated = false;
	while (pending.length > 0) {
		if (ids.size >= MAX_EXPAND_ALL_IDS) {
			truncated = true;
			break;
		}
		const frame = pending.pop();
		if (!frame) continue;
		if (frame.depth > MAX_EXPAND_ALL_DEPTH) {
			truncated = true;
			continue;
		}
		const { current, path, depth } = frame;
		const valueType = classifyValue(current);
		if (valueType !== "object" && valueType !== "array") continue;
		ids.add(pathToCanonicalId(path));
		const container = current as object;
		if (seen.has(container)) continue;
		seen.add(container);
		if (valueType === "array") {
			const array = current as unknown[];
			for (let index = array.length - 1; index >= 0; index -= 1) {
				pending.push({
					current: array[index],
					path: pathAppend(path, { type: "index", index }),
					depth: depth + 1,
				});
			}
		} else {
			const entries = Object.entries(current as Record<string, unknown>);
			for (let index = entries.length - 1; index >= 0; index -= 1) {
				const entry = entries[index];
				if (!entry) continue;
				pending.push({
					current: entry[1],
					path: pathAppend(path, { type: "key", key: entry[0] }),
					depth: depth + 1,
				});
			}
		}
	}
	return { ids, truncated };
}

export function allExpandedIds(value: unknown, format: DataFormat): Set<string> {
	return allExpandedIdsWithBudget(value, format).ids;
}

/** Search the Adapter's TreeNode projection so format-specific semantics stay authoritative. */
export function findSearchMatches(rows: TreeNode[], query: string): SearchResult {
	if (query.trim() === "") return EMPTY_SEARCH;
	const normalizedQuery = query.toLowerCase();
	const keyIds = new Set<string>();
	const valueIds = new Set<string>();
	const orderedIds: string[] = [];
	const ancestors = new Set<string>();
	const partial = rows.length > MAX_SEARCH_ROWS;
	const parents = new Map<string, string | null>();
	const limit = Math.min(rows.length, MAX_SEARCH_ROWS);
	for (let i = 0; i < limit; i++) {
		const row = rows[i];
		if (!row) continue;
		parents.set(row.id, row.parentId);
		const keyHit = row.key !== null && row.key.toLowerCase().includes(normalizedQuery);
		const pathString = pathToJsonPointer(row.path).toLowerCase();
		const pathHit = pathString.length > 0 && pathString.includes(normalizedQuery);
		// Search the full semantic value, not the truncated display preview.
		const haystack = (row.searchText ?? row.valuePreview).toLowerCase();
		const valueHit = row.kind === "scalar" && haystack.includes(normalizedQuery);
		if (keyHit || pathHit) keyIds.add(row.id);
		if (valueHit) valueIds.add(row.id);
		if (keyHit || valueHit || pathHit) {
			orderedIds.push(row.id);
			let parentId = row.parentId;
			while (parentId && !ancestors.has(parentId)) {
				ancestors.add(parentId);
				parentId = parents.get(parentId) ?? null;
			}
		}
	}
	return { keyIds, valueIds, orderedIds, ancestors, partial };
}

/** Bound per-frame rendering work: a flat 100k-item array must not emit 100k rows. */
export const MAX_RENDERED_ROWS = 2000;

export interface VisibleRowWindow {
	visible: TreeNode[];
	start: number;
	end: number;
}

/**
 * Movable rendering window (not a fixed prefix): the window recenters on
 * the selected / current-search-match row so matches beyond the budget
 * stay reachable via search and keyboard navigation.
 */
export function computeVisibleWindow(
	rows: TreeNode[],
	anchorId: string | null,
	maxRows: number = MAX_RENDERED_ROWS,
): VisibleRowWindow {
	if (rows.length <= maxRows) {
		return { visible: rows, start: 0, end: rows.length - 1 };
	}
	const anchorIndex = anchorId ? rows.findIndex((row) => row.id === anchorId) : -1;
	const center = anchorIndex >= 0 ? anchorIndex : 0;
	const start = Math.min(Math.max(0, center - Math.floor(maxRows / 2)), rows.length - maxRows);
	const visible = rows.slice(start, start + maxRows);
	return { visible, start, end: start + visible.length - 1 };
}

export type NavigationOrigin = "search" | "select";

/**
 * The render window and scroll target follow the most recent navigation
 * action: search traversal reveals the current match, while any keyboard
 * or pointer selection takes control back. A permanent search-first
 * priority would leave a keyboard-moved selection outside the DOM.
 */
export function resolveRevealAnchor(
	lastNav: NavigationOrigin,
	selectedId: string | null,
	currentMatchId: string | null,
): string | null {
	if (lastNav === "search") return currentMatchId ?? selectedId;
	return selectedId ?? currentMatchId;
}

/** Keystrokes within this window form one undo transaction. */
export const SOURCE_EDIT_GROUP_MS = 2000;

export type HistoryEditKind = "source" | "structured";

export interface HistoryEditMeta {
	kind: HistoryEditKind;
	at: number;
}

/**
 * Whether a source change joins the in-progress typing transaction instead
 * of pushing a new undo entry. Only consecutive source edits group;
 * anything structured (tree op, format, redo) starts a fresh transaction.
 * `now` is injected so tests stay deterministic.
 */
export function shouldGroupSourceEdit(
	last: HistoryEditMeta | null,
	now: number,
	windowMs: number = SOURCE_EDIT_GROUP_MS,
): boolean {
	if (last === null || last.kind !== "source") return false;
	if (now < last.at) return false;
	return now - last.at < windowMs;
}

export function uniqueObjectKey(parent: Record<string, unknown>, base: string): string {
	if (!Object.prototype.hasOwnProperty.call(parent, base)) return base;
	let suffix = 2;
	while (Object.prototype.hasOwnProperty.call(parent, `${base}${suffix}`)) suffix += 1;
	return `${base}${suffix}`;
}

/** Preserve expanded descendants across a key rename. Canonical keys escape slashes. */
export function renameExpandedBranch(ids: Set<string>, previousId: string, nextId: string): Set<string> {
	const next = new Set<string>();
	for (const id of ids) {
		next.add(id === previousId || id.startsWith(previousId + "/") ? nextId + id.slice(previousId.length) : id);
	}
	return next;
}
