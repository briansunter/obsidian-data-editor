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
}

export const EMPTY_SEARCH: SearchResult = {
	keyIds: new Set(),
	valueIds: new Set(),
	orderedIds: [],
	ancestors: new Set(),
};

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

export function allExpandedIds(value: unknown, format: DataFormat): Set<string> {
	const ids = new Set<string>([ROOT_ID]);
	const seen = new WeakSet<object>();
	const pending: Array<{ current: unknown; path: DataPath; depth: number }> = [
		{ current: value, path: pathRoot(format), depth: 0 },
	];
	while (pending.length > 0 && ids.size < MAX_EXPAND_ALL_IDS) {
		const frame = pending.pop();
		if (!frame || frame.depth > MAX_EXPAND_ALL_DEPTH) continue;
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
	return ids;
}

/** Search the Adapter's TreeNode projection so format-specific semantics stay authoritative. */
export function findSearchMatches(rows: TreeNode[], query: string): SearchResult {
	if (query.trim() === "") return EMPTY_SEARCH;
	const normalizedQuery = query.toLowerCase();
	const keyIds = new Set<string>();
	const valueIds = new Set<string>();
	const orderedIds: string[] = [];
	const ancestors = new Set<string>();
	const byId = new Map(rows.map((row) => [row.id, row]));
	for (const row of rows) {
		const keyHit = row.key !== null && row.key.toLowerCase().includes(normalizedQuery);
		const pathString = pathToJsonPointer(row.path).toLowerCase();
		const pathHit = pathString.length > 0 && pathString.includes(normalizedQuery);
		const valueHit = row.kind === "scalar" && row.valuePreview.toLowerCase().includes(normalizedQuery);
		if (keyHit || pathHit) keyIds.add(row.id);
		if (valueHit) valueIds.add(row.id);
		if (keyHit || valueHit || pathHit) {
			orderedIds.push(row.id);
			let parentId = row.parentId;
			const visitedParents = new Set<string>();
			while (parentId && !visitedParents.has(parentId)) {
				ancestors.add(parentId);
				visitedParents.add(parentId);
				parentId = byId.get(parentId)?.parentId ?? null;
			}
		}
	}
	return { keyIds, valueIds, orderedIds, ancestors };
}

export function uniqueObjectKey(parent: Record<string, unknown>, base: string): string {
	if (!Object.prototype.hasOwnProperty.call(parent, base)) return base;
	let suffix = 2;
	while (Object.prototype.hasOwnProperty.call(parent, `${base}${suffix}`)) suffix += 1;
	return `${base}${suffix}`;
}
