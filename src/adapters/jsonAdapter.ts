import type {
	DataDocumentAdapter,
	OperationResult,
	ParseResult,
	ParsedDocument,
	SerializeOptions,
	SerializeResult,
} from "./DataDocumentAdapter";
import type { TreeNode } from "../model/tree";
import { buildTreeRows, classifyValue, type TreeExpansion } from "../model/tree";
import {
	pathLast,
	pathParent,
	pathToCanonicalId,
	type DataPath,
	type DataPathSegment,
} from "../model/path";
import {
	convertScalarPreserving,
	type DataOperation,
	type StructuredValue,
} from "../model/operations";
import {
	createDiagnostic,
	type NodeDiagnostic,
	type SourceLocation,
} from "../model/diagnostics";
import { isStableNumberToken } from "../model/numericFidelity";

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

interface JsonStructuralIssue {
	unsafeNumbers: string[];
	duplicateKeys: string[];
	/** Integer-like keys whose source position JS object enumeration cannot keep. */
	reorderedKeys: string[];
}

/** Sticky so number scanning never copies the remaining source. */
const NUMBER_TOKEN = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

/** Largest array index; JS enumerates such keys first, in ascending numeric order. */
const MAX_ARRAY_INDEX = 4294967294;

/** True when a JS object would enumerate `key` as an array index. */
export function isArrayIndexKey(key: string): boolean {
	return /^(?:0|[1-9]\d{0,9})$/.test(key) && Number(key) <= MAX_ARRAY_INDEX;
}

/** The order in which a plain JS object holding these keys enumerates them. */
function enumerationOrder(keys: readonly string[]): string[] {
	const indexKeys = keys.filter(isArrayIndexKey).sort((a, b) => Number(a) - Number(b));
	return [...indexKeys, ...keys.filter((key) => !isArrayIndexKey(key))];
}

/**
 * First key whose position differs between the intended order and the order
 * a plain JS object would enumerate it in, or null when they agree.
 */
export function firstReorderedKey(keys: readonly string[]): string | null {
	const enumerated = enumerationOrder(keys);
	for (let index = 0; index < keys.length; index++) {
		if (keys[index] !== enumerated[index]) {
			// Report the integer-like key that is responsible for the move.
			const intended = keys[index];
			const actual = enumerated[index];
			if (intended !== undefined && isArrayIndexKey(intended)) return intended;
			return actual ?? intended ?? null;
		}
	}
	return null;
}

/**
 * Loss check on a raw JSON number lexeme: unsafe when the exact decimal
 * value it denotes differs from the exact decimal value serialization
 * would emit. This catches unsafe integers, over-precise decimals,
 * underflow to zero, and nonzero subnormal rounding (e.g. `3e-324` →
 * `5e-324`) with no false positives for ordinary literals like `0.1`.
 */
function isLossyNumberToken(token: string): boolean {
	return !isStableNumberToken(token);
}

/**
 * Minimal JSON scanner that records raw number lexemes and duplicate object
 * members (after escape decoding) without relying on the already-rounded
 * output of JSON.parse. Returns null when the source is not valid JSON.
 */
function scanJsonStructuralIssues(source: string): JsonStructuralIssue | null {
	const unsafeNumbers: string[] = [];
	const duplicateKeys: string[] = [];
	const reorderedKeys: string[] = [];
	let pos = 0;
	const len = source.length;

	function skipWs(): void {
		while (pos < len) {
			const c = source.charCodeAt(pos);
			if (c === 32 || c === 9 || c === 10 || c === 13) pos += 1;
			else break;
		}
	}

	function parseStringRaw(): string | null {
		if (source[pos] !== '"') return null;
		let i = pos + 1;
		while (i < len) {
			const ch = source[i];
			if (ch === "\\") {
				i += 2;
				continue;
			}
			if (ch === '"') {
				const raw = source.slice(pos, i + 1);
				pos = i + 1;
				return raw;
			}
			if (ch === "\n" || ch === "\r") return null;
			i += 1;
		}
		return null;
	}

	function parseNumberToken(): string | null {
		NUMBER_TOKEN.lastIndex = pos;
		const m = NUMBER_TOKEN.exec(source);
		if (!m) return null;
		pos += m[0].length;
		return m[0];
	}

	function parseValue(): boolean {
		skipWs();
		if (pos >= len) return false;
		const ch = source[pos];
		if (ch === '"') {
			return parseStringRaw() !== null;
		}
		if (ch === "{" || ch === "[") {
			return ch === "{" ? parseObject() : parseArray();
		}
		if (ch === "t") {
			if (source.startsWith("true", pos)) {
				pos += 4;
				return true;
			}
			return false;
		}
		if (ch === "f") {
			if (source.startsWith("false", pos)) {
				pos += 5;
				return true;
			}
			return false;
		}
		if (ch === "n") {
			if (source.startsWith("null", pos)) {
				pos += 4;
				return true;
			}
			return false;
		}
		const token = parseNumberToken();
		if (token !== null) {
			if (isLossyNumberToken(token) && !unsafeNumbers.includes(token)) unsafeNumbers.push(token);
			return true;
		}
		return false;
	}

	function parseObject(): boolean {
		// Assumes current char is '{'.
		pos += 1;
		const seen = new Set<string>();
		const order: string[] = [];
		skipWs();
		if (source[pos] === "}") {
			pos += 1;
			return true;
		}
		while (true) {
			skipWs();
			const raw = parseStringRaw();
			if (raw === null) return false;
			let key: string;
			try {
				key = JSON.parse(raw) as string;
			} catch {
				return false;
			}
			if (seen.has(key) && !duplicateKeys.includes(key)) duplicateKeys.push(key);
			else if (!seen.has(key)) order.push(key);
			seen.add(key);
			skipWs();
			if (source[pos] !== ":") return false;
			pos += 1;
			if (!parseValue()) return false;
			skipWs();
			if (source[pos] === ",") {
				pos += 1;
				continue;
			}
			if (source[pos] === "}") {
				pos += 1;
				const moved = firstReorderedKey(order);
				if (moved !== null && !reorderedKeys.includes(moved)) reorderedKeys.push(moved);
				return true;
			}
			return false;
		}
	}

	function parseArray(): boolean {
		pos += 1;
		skipWs();
		if (source[pos] === "]") {
			pos += 1;
			return true;
		}
		while (true) {
			if (!parseValue()) return false;
			skipWs();
			if (source[pos] === ",") {
				pos += 1;
				continue;
			}
			if (source[pos] === "]") {
				pos += 1;
				return true;
			}
			return false;
		}
	}

	skipWs();
	if (!parseValue()) return null;
	skipWs();
	if (pos !== len) return null;
	return { unsafeNumbers, duplicateKeys, reorderedKeys };
}

function setOwnJsonProperty(object: Record<string, unknown>, key: string, value: unknown): void {
	Object.defineProperty(object, key, {
		value,
		writable: true,
		enumerable: true,
		configurable: true,
	});
}

/**
 * Build an object whose members serialize in exactly the given order.
 * Plain JS objects always enumerate integer-like keys ("0", "404") first,
 * so an order that would put one elsewhere is refused instead of being
 * silently rewritten on save.
 */
function rebuildJsonObject(
	entries: Iterable<readonly [string, unknown]>,
	addedKey?: string,
): Record<string, unknown> {
	const list = [...entries];
	// A newly added key may land elsewhere (the tree shows where), but the
	// keys that already exist must keep their relative order.
	const moved = firstReorderedKey(
		list.map(([key]) => key).filter((key) => addedKey === undefined || key !== addedKey),
	);
	if (moved !== null) {
		throw new Error(
			`Key ${JSON.stringify(moved)} cannot keep this position: JSON objects here always write integer-like keys first, in numeric order. Use source mode to arrange these keys by hand.`,
		);
	}
	const out: Record<string, unknown> = {};
	for (const [key, value] of list) setOwnJsonProperty(out, key, value);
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
		for (const k of Object.keys(value).sort()) {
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
		// Explicit policy: blank source is the valid empty-editor state (null),
		// not a syntax error. It is saveable even when "allow invalid source"
		// is off; UI emptiness and JSON syntax validity are separate concepts.
		if (trimmed.length === 0) {
			return {
				ok: true,
				document: { format: "json", value: null },
				diagnostics: [],
			};
		}
		try {
			const value = JSON.parse(source) as unknown;
			// Overflowing literals such as 1e309 are valid JSON but parse to
			// Infinity. The scanner below reports them as precision-unsafe so
			// the file stays editable (and saveable) in source mode.
			if (hasNonFiniteNumber(value) && (scanJsonStructuralIssues(source)?.unsafeNumbers.length ?? 0) === 0) {
				throw new Error("JSON cannot contain non-finite numbers");
			}
			// Detect precision loss and duplicate members at the lexeme level:
			// checking Number.isSafeInteger() after parsing cannot recover the
			// original literal, and plain objects silently collapse duplicates.
			// Unsafe documents stay editable as source but refuse tree edits so
			// an unrelated field change can never rewrite untouched values.
			const structural = scanJsonStructuralIssues(source);
			if (structural) {
				const diagnostics: NodeDiagnostic[] = [];
				let treeSupported: boolean | undefined;
				if (structural.unsafeNumbers.length > 0) {
					treeSupported = false;
					diagnostics.push(
						createDiagnostic({
							severity: "warning",
							source: "parser",
							message: `Tree editing disabled: number literal(s) ${structural.unsafeNumbers.slice(0, 3).join(", ")} cannot round-trip through binary64 without changing value. Use source mode.`,
						}),
					);
				}
				if (structural.duplicateKeys.length > 0) {
					treeSupported = false;
					diagnostics.push(
						createDiagnostic({
							severity: "warning",
							source: "parser",
							message: `Tree editing disabled: duplicate object member(s) ${structural.duplicateKeys.slice(0, 3).map((k) => JSON.stringify(k)).join(", ")} would be collapsed by tree editing. Use source mode or normalize explicitly.`,
						}),
					);
				}
				if (structural.reorderedKeys.length > 0) {
					treeSupported = false;
					diagnostics.push(
						createDiagnostic({
							severity: "warning",
							source: "parser",
							message: `Tree editing disabled: integer-like key(s) ${structural.reorderedKeys.slice(0, 3).map((k) => JSON.stringify(k)).join(", ")} would be moved ahead of other keys by tree editing. Use source mode to keep the current key order.`,
						}),
					);
				}
				if (treeSupported === false) {
					return {
						ok: true,
						document: { format: "json", value, treeSupported: false },
						diagnostics,
					};
				}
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
		// A source-only document's value has already lost information
		// (rounded numbers, collapsed duplicates, reordered keys); its source
		// text is the only faithful copy, so never regenerate it from value.
		if (document.treeSupported === false) {
			throw new Error("Cannot serialize a source-only JSON document; edit it in source mode");
		}
		assertFiniteJsonNumbers(document.value, "JSON document");
		const indent = options.jsonIndent === "tab" ? "\t" : (options.jsonIndent ?? 2);
		const value = options.jsonSortKeysOnFormat ? sortKeysDeep(document.value) : document.value;
		let text = JSON.stringify(value, null, indent);
		if (text === undefined) text = "null";
		if (options.jsonTrailingNewline && !text.endsWith("\n")) text += "\n";
		return { text };
	},

	buildTree(document: ParsedDocument, expanded: TreeExpansion, maxRows = Infinity): TreeNode[] {
		return buildTreeRows(document.value, "json", expanded, maxRows);
	},

	getValue(document: ParsedDocument, path: DataPath): unknown {
		return getAt(document.value, path);
	},

	applyOperation(document: ParsedDocument, operation: DataOperation): OperationResult {
		const diagnostics: NodeDiagnostic[] = [];
		if (document.treeSupported === false) {
			const message = "Tree editing is disabled for this document (precision-unsafe numbers, duplicate keys, or integer-like keys out of order); use source mode";
			return {
				ok: false,
				document,
				diagnostics: [createDiagnostic({ severity: "error", source: "operation", message })],
				reason: message,
			};
		}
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
				if (op.key === undefined) throw new Error("Object insert requires a key");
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
				return setAt(root, parentPath, rebuildJsonObject(entries, newKey));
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
			const converted = convertScalarPreserving(current, op.nextType);
			const isContainer = currentType === "object" || currentType === "array";
			const containerSize =
				current !== null && typeof current === "object"
					? Array.isArray(current)
						? current.length
						: Object.keys(current).length
					: 0;
			// Empty containers carry no content: converting {} -> 0 is not lossy.
			const lossy = isContainer ? containerSize > 0 : converted.lossy;
			if (lossy) {
				diagnostics.push(
					createDiagnostic({
						severity: "warning",
						source: "operation",
						message: isContainer
							? "Conversion discarded child values"
							: "Conversion discarded scalar content",
						path: op.path,
					}),
				);
			}
			return setAt(root, op.path, converted.value);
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
		return rebuildJsonObject([[key, value], ...Object.entries(parent)], key);
	}
	if (position === "child-end" || !referencePath) {
		return rebuildJsonObject([...Object.entries(parent), [key, value]], key);
	}
	const last = pathLast(referencePath);
	if (!last || last.type !== "key") {
		return rebuildJsonObject([...Object.entries(parent), [key, value]], key);
	}
	const entries: [string, unknown][] = [];
	for (const [k, v] of Object.entries(parent)) {
		if (position === "before" && k === last.key) entries.push([key, value]);
		entries.push([k, v]);
		if (position === "after" && k === last.key) entries.push([key, value]);
	}
	return rebuildJsonObject(entries, key);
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

export function getCanonicalIdAt(_document: ParsedDocument, path: DataPath): string {
	return pathToCanonicalId(path);
}

export type { DataPathSegment };
