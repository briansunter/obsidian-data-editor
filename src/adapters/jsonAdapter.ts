import type {
	DataDocumentAdapter,
	OperationResult,
	ParseResult,
	ParsedDocument,
	SerializeOptions,
	SerializeResult,
} from "./DataDocumentAdapter";
import type { TreeNode } from "../model/tree";
import { buildTreeRows, classifyValue } from "../model/tree";
import {
	pathLast,
	pathParent,
	pathToCanonicalId,
	type DataPath,
	type DataPathSegment,
} from "../model/path";
import {
	emptyValueForType,
	type DataOperation,
	type StructuredValue,
	type StructuredValueType,
} from "../model/operations";
import {
	createDiagnostic,
	type NodeDiagnostic,
	type SourceLocation,
} from "../model/diagnostics";

function jsonErrorLocation(message: string, source: string): SourceLocation | undefined {
	// V8 messages: "Unexpected token } in JSON at position 42 (line 3 column 5)"
	// or older: "Unexpected token } in JSON at position 42"
	const lineColMatch = message.match(/\(line\s+(\d+)\s+column\s+(\d+)\)/);
	const offsetMatch = message.match(/(?:position|at offset)\s+(\d+)/i);
	let line: number | undefined;
	let column: number | undefined;
	let offset: number | undefined;
	if (lineColMatch) {
		line = Number(lineColMatch[1]);
		column = Number(lineColMatch[2]);
	}
	if (offsetMatch) offset = Number(offsetMatch[1]);
	if (offset !== undefined && line === undefined) {
		// Derive line/col from offset
		let l = 1;
		let lastNl = -1;
		const limit = Math.min(offset, source.length);
		for (let i = 0; i < limit; i++) {
			if (source.charCodeAt(i) === 10) {
				l += 1;
				lastNl = i;
			}
		}
		line = l;
		column = offset - lastNl;
	}
	if (line === undefined && offset === undefined) return undefined;
	return { line, column, offset };
}

type JsonContainerSegment = { type: "key"; key: string } | { type: "index"; index: number };

function containerSegments(path: DataPath): JsonContainerSegment[] {
	const out: JsonContainerSegment[] = [];
	for (const seg of path.segments) {
		if (seg.type === "document") continue;
		out.push(seg);
	}
	return out;
}

function cloneValue<T>(value: T): T {
	return structuredClone(value);
}

function hasNonFiniteNumber(value: unknown, seen = new Set<object>()): boolean {
	if (typeof value === "number") return !Number.isFinite(value);
	if (value === null || typeof value !== "object") return false;
	if (seen.has(value)) return false;
	seen.add(value);
	for (const child of Array.isArray(value) ? value : Object.values(value)) {
		if (hasNonFiniteNumber(child, seen)) return true;
	}
	return false;
}

function assertFiniteJsonNumbers(value: unknown, label: string): void {
	if (hasNonFiniteNumber(value)) throw new Error(`${label} cannot contain non-finite numbers`);
}

function setOwnJsonProperty(object: Record<string, unknown>, key: string, value: unknown): void {
	Object.defineProperty(object, key, {
		value,
		writable: true,
		enumerable: true,
		configurable: true,
	});
}

function rebuildJsonObject(entries: Iterable<readonly [string, unknown]>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [key, value] of entries) setOwnJsonProperty(out, key, value);
	return out;
}

function getAt(root: unknown, path: DataPath): unknown {
	let current: unknown = root;
	for (const seg of containerSegments(path)) {
		if (seg.type === "key") {
			if (current === null || typeof current !== "object" || Array.isArray(current)) return undefined;
			if (!Object.prototype.hasOwnProperty.call(current, seg.key)) return undefined;
			current = (current as Record<string, unknown>)[seg.key];
		} else {
			if (!Array.isArray(current)) return undefined;
			current = current[seg.index];
		}
	}
	return current;
}

function assertExistingJsonPath(root: unknown, path: DataPath, label: string): unknown {
	if (path.format !== "json") throw new Error(`${label} must use a JSON path`);
	let current: unknown = root;
	for (const segment of path.segments) {
		if (segment.type === "document") throw new Error(`${label} cannot contain document segments`);
		if (segment.type === "key") {
			if (current === null || typeof current !== "object" || Array.isArray(current)) {
				throw new Error(`${label} has a key below a non-object value`);
			}
			if (!Object.prototype.hasOwnProperty.call(current, segment.key)) {
				throw new Error(`${label} does not exist`);
			}
			current = (current as Record<string, unknown>)[segment.key];
			continue;
		}
		if (!Array.isArray(current)) throw new Error(`${label} has an index below a non-array value`);
		if (!Number.isInteger(segment.index) || segment.index < 0 || segment.index >= current.length) {
			throw new Error(`${label} has an out-of-range array index`);
		}
		current = current[segment.index];
	}
	return current;
}

function samePathSegment(a: DataPathSegment, b: DataPathSegment): boolean {
	return (
		a.type === b.type &&
		((a.type === "key" && b.type === "key" && a.key === b.key) ||
			(a.type === "index" && b.type === "index" && a.index === b.index))
	);
}

function assertImmediateExistingChildPath(root: unknown, parentPath: DataPath, referencePath: DataPath): DataPathSegment {
	assertExistingJsonPath(root, referencePath, "Insert reference path");
	if (referencePath.segments.length !== parentPath.segments.length + 1) {
		throw new Error("Insert reference path must be an immediate child of the parent path");
	}
	for (let index = 0; index < parentPath.segments.length; index++) {
		const parentSegment = parentPath.segments[index];
		const referenceSegment = referencePath.segments[index];
		if (!parentSegment || !referenceSegment || !samePathSegment(parentSegment, referenceSegment)) {
			throw new Error("Insert reference path must be an immediate child of the parent path");
		}
	}
	const last = pathLast(referencePath);
	if (!last || last.type === "document") throw new Error("Insert reference path must identify a child");
	return last;
}

function setAt(root: unknown, path: DataPath, value: unknown): unknown {
	const segs = containerSegments(path);
	if (segs.length === 0) return value;
	const next = cloneValue(root);
	let parent: unknown = next;
	for (let i = 0; i < segs.length - 1; i++) {
		const seg = segs[i];
		if (!seg) return next;
		if (seg.type === "key") {
			parent = (parent as Record<string, unknown>)[seg.key];
		} else {
			parent = (parent as unknown[])[seg.index];
		}
	}
	const last = segs[segs.length - 1];
	if (!last) return next;
	if (last.type === "key") {
		(parent as Record<string, unknown>)[last.key] = value;
	} else {
		(parent as unknown[])[last.index] = value;
	}
	return next;
}

function reorderObjectKey(obj: Record<string, unknown>, oldKey: string, newKey: string): Record<string, unknown> {
	const entries: [string, unknown][] = [];
	for (const [k, v] of Object.entries(obj)) {
		entries.push([k === oldKey ? newKey : k, v]);
	}
	return rebuildJsonObject(entries);
}

function sortKeysDeep(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sortKeysDeep);
	if (value !== null && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const k of Object.keys(value as Record<string, unknown>).sort()) {
			setOwnJsonProperty(out, k, sortKeysDeep((value as Record<string, unknown>)[k]));
		}
		return out;
	}
	return value;
}

export const jsonAdapter: DataDocumentAdapter = {
	format: "json",

	parse(source: string): ParseResult {
		const trimmed = source.trim();
		if (trimmed.length === 0) {
			return {
				ok: true,
				document: { format: "json", value: null },
				diagnostics: [],
			};
		}
		try {
			const value = JSON.parse(source) as unknown;
			if (hasNonFiniteNumber(value)) {
				throw new Error("JSON cannot contain non-finite numbers");
			}
			return {
				ok: true,
				document: { format: "json", value },
				diagnostics: [],
			};
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return {
				ok: false,
				document: null,
				diagnostics: [
					createDiagnostic({
						severity: "error",
						source: "parser",
						message,
						location: jsonErrorLocation(message, source),
					}),
				],
			};
		}
	},

	selectDocument(document: ParsedDocument, _index: number): ParsedDocument {
		return document;
	},

	serialize(document: ParsedDocument, options: SerializeOptions): SerializeResult {
		assertFiniteJsonNumbers(document.value, "JSON document");
		const indent = options.jsonIndent === "tab" ? "\t" : (options.jsonIndent ?? 2);
		const value = options.jsonSortKeysOnFormat ? sortKeysDeep(document.value) : document.value;
		let text = JSON.stringify(value, null, indent);
		if (text === undefined) text = "null";
		if (options.jsonTrailingNewline && !text.endsWith("\n")) text += "\n";
		return { text };
	},

	buildTree(document: ParsedDocument, expanded: Set<string>): TreeNode[] {
		return buildTreeRows(document.value, "json", expanded);
	},

	getValue(document: ParsedDocument, path: DataPath): unknown {
		return getAt(document.value, path);
	},

	applyOperation(document: ParsedDocument, operation: DataOperation): OperationResult {
		const diagnostics: NodeDiagnostic[] = [];
		try {
			assertFiniteJsonNumbers(document.value, "JSON document");
			const next = applyOperationToValue(document.value, operation, diagnostics);
			return {
				ok: true,
				document: { format: "json", value: next },
				diagnostics,
			};
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			diagnostics.push(createDiagnostic({ severity: "error", source: "operation", message }));
			return {
				ok: false,
				document,
				diagnostics,
				reason: message,
			};
		}
	},
};

function applyOperationToValue(root: unknown, op: DataOperation, diagnostics: NodeDiagnostic[]): unknown {
	switch (op.type) {
		case "set-value":
			assertFiniteJsonNumbers(op.value, "Set value");
			assertExistingJsonPath(root, op.path, "Set-value path");
			return setAt(root, op.path, cloneValue(op.value));

		case "rename-key": {
			assertExistingJsonPath(root, op.path, "Rename path");
			const last = pathLast(op.path);
			if (!last || last.type !== "key") {
				throw new Error("Cannot rename a non-object key");
			}
			const parentPath = pathParent(op.path);
			if (!parentPath) throw new Error("Cannot rename root");
			const parent = getAt(root, parentPath);
			if (parent === null || typeof parent !== "object" || Array.isArray(parent)) {
				throw new Error("Parent is not an object");
			}
			const obj = parent as Record<string, unknown>;
			if (last.key === op.nextKey) return root;
			if (Object.prototype.hasOwnProperty.call(obj, op.nextKey)) {
				throw new Error(`Key "${op.nextKey}" already exists`);
			}
			return setAt(root, parentPath, reorderObjectKey(obj, last.key, op.nextKey));
		}

		case "insert-child": {
			assertFiniteJsonNumbers(op.value, "Insert value");
			const parent = assertExistingJsonPath(root, op.parentPath, "Insert parent path");
			const value = cloneValue(op.value);
			if (parent === null) throw new Error("Cannot insert into null");
			if (Array.isArray(parent)) {
				if (op.position === "before" || op.position === "after") {
					if (!op.referencePath) throw new Error("Insert before/after requires a reference path");
					const reference = assertImmediateExistingChildPath(root, op.parentPath, op.referencePath);
					if (reference.type !== "index") throw new Error("Array insert reference must be an array index");
				}
				return setAt(root, op.parentPath, insertIntoArray(parent, op.position, op.referencePath, value));
			}
			if (typeof parent === "object") {
				if (op.position === "before" || op.position === "after") {
					if (!op.referencePath) throw new Error("Insert before/after requires a reference path");
					const reference = assertImmediateExistingChildPath(root, op.parentPath, op.referencePath);
					if (reference.type !== "key") throw new Error("Object insert reference must be an object key");
				}
				if (!op.key) throw new Error("Object insert requires a key");
				if (Object.prototype.hasOwnProperty.call(parent, op.key)) {
					throw new Error(`Key "${op.key}" already exists`);
				}
				return setAt(
					root,
					op.parentPath,
					insertIntoObject(parent as Record<string, unknown>, op.position, op.referencePath, op.key, value),
				);
			}
			throw new Error("Cannot insert into a scalar");
		}

		case "delete-node": {
			assertExistingJsonPath(root, op.path, "Delete path");
			const last = pathLast(op.path);
			const parentPath = pathParent(op.path);
			if (!last || !parentPath) throw new Error("Cannot delete root");
			const parent = getAt(root, parentPath);
			if (Array.isArray(parent) && last.type === "index") {
				const next: unknown[] = [...(parent as unknown[])];
				next.splice(last.index, 1);
				return setAt(root, parentPath, next);
			}
			if (parent !== null && typeof parent === "object" && last.type === "key") {
				const next = rebuildJsonObject(
					Object.entries(parent as Record<string, unknown>).filter(([key]) => key !== last.key),
				);
				return setAt(root, parentPath, next);
			}
			throw new Error("Path/parent type mismatch");
		}

		case "duplicate-node": {
			assertExistingJsonPath(root, op.path, "Duplicate path");
			const last = pathLast(op.path);
			const parentPath = pathParent(op.path);
			if (!last || !parentPath) throw new Error("Cannot duplicate root");
			const value = getAt(root, op.path);
			const cloned = cloneValue(value) as StructuredValue;
			const parent = getAt(root, parentPath);
			if (Array.isArray(parent) && last.type === "index") {
				const next: unknown[] = [...(parent as unknown[])];
				next.splice(last.index + 1, 0, cloned);
				return setAt(root, parentPath, next);
			}
			if (parent !== null && typeof parent === "object" && last.type === "key") {
				const newKey = nextAvailableKey(parent as Record<string, unknown>, last.key);
				const entries: [string, unknown][] = [];
				for (const [k, v] of Object.entries(parent as Record<string, unknown>)) {
					entries.push([k, v]);
					if (k === last.key) entries.push([newKey, cloned]);
				}
				return setAt(root, parentPath, rebuildJsonObject(entries));
			}
			throw new Error("Path/parent type mismatch");
		}

		case "move-node": {
			assertExistingJsonPath(root, op.path, "Move path");
			const last = pathLast(op.path);
			const parentPath = pathParent(op.path);
			if (!last || !parentPath) throw new Error("Cannot move root");
			const parent = getAt(root, parentPath);
			if (Array.isArray(parent) && last.type === "index") {
				const next: unknown[] = [...(parent as unknown[])];
				const targetIdx = op.direction === "up" ? last.index - 1 : last.index + 1;
				if (targetIdx < 0 || targetIdx >= next.length) return root;
				const a = next[last.index];
				next[last.index] = next[targetIdx];
				next[targetIdx] = a;
				return setAt(root, parentPath, next);
			}
			if (parent !== null && typeof parent === "object" && last.type === "key") {
				const entries = Object.entries(parent as Record<string, unknown>);
				const idx = entries.findIndex(([k]) => k === last.key);
				if (idx < 0) return root;
				const targetIdx = op.direction === "up" ? idx - 1 : idx + 1;
				if (targetIdx < 0 || targetIdx >= entries.length) return root;
				const a = entries[idx];
				const b = entries[targetIdx];
				if (!a || !b) return root;
				entries[idx] = b;
				entries[targetIdx] = a;
				return setAt(root, parentPath, rebuildJsonObject(entries));
			}
			throw new Error("Path/parent type mismatch");
		}

		case "convert-node": {
			const current = assertExistingJsonPath(root, op.path, "Convert path");
			const currentType = classifyValue(current);
			if (currentType === op.nextType) return root;
			const isLossy =
				(currentType === "object" || currentType === "array") &&
				current !== null &&
				typeof current === "object" &&
				(Array.isArray(current) ? current.length > 0 : Object.keys(current as Record<string, unknown>).length > 0);
			if (isLossy) {
				diagnostics.push(
					createDiagnostic({
						severity: "warning",
						source: "operation",
						message: "Conversion discarded child values",
						path: op.path,
					}),
				);
			}
			const next = convertScalar(current, op.nextType);
			return setAt(root, op.path, next);
		}
	}
}

function insertIntoArray(
	parent: unknown[],
	position: "before" | "after" | "child-start" | "child-end",
	referencePath: DataPath | undefined,
	value: StructuredValue,
): unknown[] {
	const next = [...parent];
	if (position === "child-start") {
		next.unshift(value);
		return next;
	}
	if (position === "child-end" || !referencePath) {
		next.push(value);
		return next;
	}
	const last = pathLast(referencePath);
	if (!last || last.type !== "index") {
		next.push(value);
		return next;
	}
	const offset = position === "before" ? 0 : 1;
	next.splice(last.index + offset, 0, value);
	return next;
}

function insertIntoObject(
	parent: Record<string, unknown>,
	position: "before" | "after" | "child-start" | "child-end",
	referencePath: DataPath | undefined,
	key: string,
	value: StructuredValue,
): Record<string, unknown> {
	if (position === "child-start") {
		return rebuildJsonObject([[key, value], ...Object.entries(parent)]);
	}
	if (position === "child-end" || !referencePath) {
		return rebuildJsonObject([...Object.entries(parent), [key, value]]);
	}
	const last = pathLast(referencePath);
	if (!last || last.type !== "key") {
		return rebuildJsonObject([...Object.entries(parent), [key, value]]);
	}
	const entries: [string, unknown][] = [];
	for (const [k, v] of Object.entries(parent)) {
		if (position === "before" && k === last.key) entries.push([key, value]);
		entries.push([k, v]);
		if (position === "after" && k === last.key) entries.push([key, value]);
	}
	return rebuildJsonObject(entries);
}

function nextAvailableKey(parent: Record<string, unknown>, baseKey: string): string {
	let candidate = `${baseKey}_copy`;
	let n = 2;
	while (Object.prototype.hasOwnProperty.call(parent, candidate)) {
		candidate = `${baseKey}_copy_${n}`;
		n += 1;
	}
	return candidate;
}

function convertScalar(value: unknown, nextType: StructuredValueType): StructuredValue {
	const currentType = classifyValue(value);
	if (currentType === "string" && nextType === "number") {
		const n = Number(value);
		if (Number.isFinite(n)) return n;
		return 0;
	}
	if (currentType === "string" && nextType === "boolean") {
		const s = String(value).trim().toLowerCase();
		if (s === "true") return true;
		if (s === "false") return false;
		return false;
	}
	if (currentType === "number" && nextType === "string") return String(value);
	if (currentType === "boolean" && nextType === "string") return String(value);
	return emptyValueForType(nextType);
}

export function getCanonicalIdAt(_document: ParsedDocument, path: DataPath): string {
	return pathToCanonicalId(path);
}

export type { DataPathSegment };
