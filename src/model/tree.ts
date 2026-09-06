import type { DataFormat } from "../view/viewTypes";
import { pathAppend, pathRoot, pathToCanonicalId, type DataPath } from "./path";

export type DataNodeKind = "object" | "array" | "scalar";
export type ValueType = "string" | "number" | "boolean" | "null" | "object" | "array";

export interface NodeMetadata {
	hasComment?: boolean;
	commentText?: string;
	anchor?: string;
	alias?: string;
	tag?: string;
}

export interface TreeNode {
	id: string;
	path: DataPath;
	parentId: string | null;
	depth: number;
	kind: DataNodeKind;
	key: string | null;
	index: number | null;
	valueType: ValueType;
	valuePreview: string;
	/** Full semantic text for search; never truncated. Containers use "". */
	searchText?: string;
	childCount: number;
	expandable: boolean;
	metadata?: NodeMetadata;
}

/** Full searchable content for a scalar, without display truncation. */
export function searchTextFor(value: unknown, valueType: ValueType): string {
	if (valueType === "object" || valueType === "array") return "";
	if (valueType === "null") return "null";
	if (typeof value === "string") return value;
	return String(value);
}

export function classifyValue(value: unknown): ValueType {
	if (value === null) return "null";
	if (Array.isArray(value)) return "array";
	if (typeof value === "object") return "object";
	if (typeof value === "string") return "string";
	if (typeof value === "number") return "number";
	if (typeof value === "boolean") return "boolean";
	return "null";
}

export function valuePreview(value: unknown, valueType: ValueType): string {
	if (valueType === "object") {
		const keys = Object.keys(value as Record<string, unknown>);
		return `{${keys.length}}`;
	}
	if (valueType === "array") {
		return `[${(value as unknown[]).length}]`;
	}
	if (valueType === "null") return "null";
	if (valueType === "string") {
		const s = value as string;
		if (s.length > 60) return JSON.stringify(s.slice(0, 60)) + "…";
		return JSON.stringify(s);
	}
	return String(value);
}

export function childCountOf(value: unknown): number {
	if (Array.isArray(value)) return value.length;
	if (value !== null && typeof value === "object") return Object.keys(value as Record<string, unknown>).length;
	return 0;
}

export function buildTreeRows(value: unknown, format: DataFormat, expanded: Set<string>): TreeNode[] {
	const rows: TreeNode[] = [];
	walk(value, pathRoot(format), null, 0, null, null, expanded, rows);
	return rows;
}

function walk(
	value: unknown,
	path: DataPath,
	parentId: string | null,
	depth: number,
	key: string | null,
	index: number | null,
	expanded: Set<string>,
	out: TreeNode[],
): void {
	const id = pathToCanonicalId(path);
	const valueType = classifyValue(value);
	const cc = childCountOf(value);
	const expandable = valueType === "object" || valueType === "array";
	const kind: DataNodeKind = valueType === "object" ? "object" : valueType === "array" ? "array" : "scalar";
	out.push({
		id,
		path,
		parentId,
		depth,
		kind,
		key,
		index,
		valueType,
		valuePreview: valuePreview(value, valueType),
		searchText: searchTextFor(value, valueType),
		childCount: cc,
		expandable,
	});
	if (!expandable || cc === 0) return;
	if (!expanded.has(id)) return;
	if (valueType === "array") {
		const arr = value as unknown[];
		for (let i = 0; i < arr.length; i++) {
			walk(arr[i], pathAppend(path, { type: "index", index: i }), id, depth + 1, null, i, expanded, out);
		}
	} else {
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			walk(v, pathAppend(path, { type: "key", key: k }), id, depth + 1, k, null, expanded, out);
		}
	}
}

export function collectExpandableIds(value: unknown, format: DataFormat, maxDepth?: number): string[] {
	const ids: string[] = [];
	const visit = (v: unknown, path: DataPath, depth: number): void => {
		const vt = classifyValue(v);
		if (vt !== "object" && vt !== "array") return;
		ids.push(pathToCanonicalId(path));
		if (maxDepth !== undefined && depth >= maxDepth) return;
		if (vt === "array") {
			(v as unknown[]).forEach((child, i) =>
				visit(child, pathAppend(path, { type: "index", index: i }), depth + 1),
			);
		} else {
			for (const [k, child] of Object.entries(v as Record<string, unknown>)) {
				visit(child, pathAppend(path, { type: "key", key: k }), depth + 1);
			}
		}
	};
	visit(value, pathRoot(format), 0);
	return ids;
}
