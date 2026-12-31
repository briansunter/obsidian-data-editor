import type {
	DataDocumentAdapter,
	OperationResult,
	ParseResult,
	ParsedDocument,
	SerializeOptions,
	SerializeResult,
} from "./DataDocumentAdapter";
import type { TreeNode } from "../model/tree";
import { classifyValue, type TreeExpansion } from "../model/tree";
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
	type PreservedConversion,
	type StructuredValue,
	type StructuredValueType,
} from "../model/operations";
import {
	applyTextEdits,
	buildJsonCstTree,
	deleteSlot,
	eolOf,
	findCstNode,
	formatJsonCst,
	insertSlot,
	isMultilineDocument,
	lineIndent,
	memberSeparator,
	nodeText,
	nodeValue,
	parseJsonCst,
	renderValue,
	slotsOf,
	swapSlots,
	type CstNode,
	type JsonCst,
	type TextEdit,
} from "./jsonCst";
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

/**
 * Build a plain object from entries. Its enumeration order is irrelevant:
 * the value only checks and describes an edit, while the saved text is
 * produced by splicing the original source (see jsonCst.ts).
 */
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

/** Adapter state carried in `ParsedDocument.raw`. */
interface JsonState {
	cst: JsonCst;
	/** True once a tree edit produced this text (serialize returns it as is). */
	edited: boolean;
	/** The edit created the whole document from blank source. */
	generatedRoot?: boolean;
}

function getJsonState(document: ParsedDocument): JsonState {
	const raw = document.raw as JsonState | undefined;
	if (raw && typeof raw === "object" && "cst" in raw) return raw;
	// Documents built by hand (tests, older callers): derive a CST from the value.
	assertFiniteJsonNumbers(document.value, "JSON document");
	const source = document.value === undefined ? "" : JSON.stringify(document.value, null, 2);
	return { cst: parseJsonCst(source ?? ""), edited: false };
}

/** Indentation unit used by the document itself, for new nested content. */
function detectIndentUnit(source: string): string {
	const m = /\n([ \t]+)\S/.exec(source);
	if (!m || !m[1]) return "  ";
	return m[1].startsWith("\t") ? "\t" : m[1];
}

function indentUnitOf(options: SerializeOptions): string {
	return options.jsonIndent === "tab" ? "\t" : " ".repeat(options.jsonIndent ?? 2);
}

function jsonValuesEqual(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (typeof a === "number" && typeof b === "number") return Number.isNaN(a) && Number.isNaN(b);
	if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	if (Array.isArray(a) && Array.isArray(b)) {
		return a.length === b.length && a.every((item, index) => jsonValuesEqual(item, b[index]));
	}
	const ak = Object.keys(a);
	const bk = Object.keys(b);
	if (ak.length !== bk.length) return false;
	return ak.every(
		(key) =>
			Object.prototype.hasOwnProperty.call(b, key) &&
			jsonValuesEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
	);
}

function requireNode(cst: JsonCst, path: DataPath, label: string): CstNode {
	const node = findCstNode(cst, path);
	if (!node) throw new Error(`${label} does not exist`);
	return node;
}

function slotIndex(container: CstNode, segment: DataPathSegment | null | undefined): number {
	if (!segment) return -1;
	if (container.type === "object" && segment.type === "key") {
		return container.members.findIndex((member) => member.key === segment.key);
	}
	if (container.type === "array" && segment.type === "index") {
		return segment.index < container.items.length ? segment.index : -1;
	}
	return -1;
}

function requireSlots(cst: JsonCst, path: DataPath, label: string) {
	const slots = slotsOf(requireNode(cst, path, label));
	if (!slots) throw new Error(`${label} is not an object or array`);
	return slots;
}

/** Replace one value's text, keeping it when the value is unchanged. */
function setValueEdit(cst: JsonCst, node: CstNode, value: unknown, indentUnit: string): TextEdit | null {
	if (node.type !== "object" && node.type !== "array" && jsonValuesEqual(nodeValue(cst, node), value)) {
		// Same value: keep the literal (number spelling, string escapes).
		return null;
	}
	const multiline = isMultilineDocument(cst);
	return {
		offset: node.offset,
		length: node.end - node.offset,
		text: renderValue(value, multiline, lineIndent(cst.source, node.offset), indentUnit, eolOf(cst.source)),
	};
}

/**
 * Turn an Operation into text edits on the original source. `baseValue` is
 * the decoded document, used only to name duplicated keys consistently
 * with the value-level operation.
 */
function operationEdits(cst: JsonCst, baseValue: unknown, op: DataOperation, indentUnit: string): TextEdit[] {
	switch (op.type) {
		case "set-value": {
			const node = requireNode(cst, op.path, "Set-value path");
			const edit = setValueEdit(cst, node, op.value, indentUnit);
			return edit ? [edit] : [];
		}
		case "convert-node": {
			throw new Error("convert-node must be resolved to set-value before splicing");
		}
		case "rename-key": {
			const last = pathLast(op.path);
			const parentPath = pathParent(op.path);
			if (!last || last.type !== "key" || !parentPath) throw new Error("Cannot rename a non-object key");
			const parent = requireNode(cst, parentPath, "Rename parent");
			if (parent.type !== "object") throw new Error("Parent is not an object");
			const member = parent.members.find((m) => m.key === last.key);
			if (!member) throw new Error("Rename path does not exist");
			if (op.nextKey === last.key) return [];
			return [{ offset: member.keyOffset, length: member.keyEnd - member.keyOffset, text: JSON.stringify(op.nextKey) }];
		}
		case "insert-child": {
			const target = requireSlots(cst, op.parentPath, "Insert parent path");
			const n = target.slots.length;
			let index = op.position === "child-start" ? 0 : n;
			if (op.position === "before" || op.position === "after") {
				const ref = op.referencePath ? slotIndex(target.container, pathLast(op.referencePath)) : -1;
				if (ref < 0) throw new Error("Insert reference path does not exist");
				index = op.position === "before" ? ref : ref + 1;
			}
			const container = target.container;
			if (container.type === "object") {
				if (op.key === undefined) throw new Error("Object insert requires a key");
				const key = op.key;
				const separator = memberSeparator(cst, container);
				return [
					insertSlot(cst, target, index, indentUnit, (multiline, memberIndent) =>
						`${JSON.stringify(key)}${separator}${renderValue(op.value, multiline, memberIndent, indentUnit, eolOf(cst.source))}`,
					),
				];
			}
			return [
				insertSlot(cst, target, index, indentUnit, (multiline, memberIndent) =>
					renderValue(op.value, multiline, memberIndent, indentUnit, eolOf(cst.source)),
				),
			];
		}
		case "delete-node": {
			const parentPath = pathParent(op.path);
			if (!parentPath) throw new Error("Cannot delete root");
			const target = requireSlots(cst, parentPath, "Delete parent");
			const index = slotIndex(target.container, pathLast(op.path));
			if (index < 0) throw new Error("Delete path does not exist");
			return [deleteSlot(cst, target, index)];
		}
		case "duplicate-node": {
			const parentPath = pathParent(op.path);
			if (!parentPath) throw new Error("Cannot duplicate root");
			const target = requireSlots(cst, parentPath, "Duplicate parent");
			const index = slotIndex(target.container, pathLast(op.path));
			if (index < 0) throw new Error("Duplicate path does not exist");
			const container = target.container;
			let text: string;
			if (container.type === "object") {
				const member = container.members[index];
				const parentValue = getAt(baseValue, parentPath) as Record<string, unknown>;
				if (!member) throw new Error("Duplicate path does not exist");
				const newKey = nextAvailableKey(parentValue, member.key);
				text = `${JSON.stringify(newKey)}${cst.source.slice(member.keyEnd, member.value.offset)}${nodeText(cst, member.value)}`;
			} else {
				const item = container.items[index];
				if (!item) throw new Error("Duplicate path does not exist");
				text = nodeText(cst, item);
			}
			return [insertSlot(cst, target, index + 1, indentUnit, () => text)];
		}
		case "move-node": {
			const parentPath = pathParent(op.path);
			if (!parentPath) throw new Error("Cannot move root");
			const target = requireSlots(cst, parentPath, "Move parent");
			const index = slotIndex(target.container, pathLast(op.path));
			if (index < 0) throw new Error("Move path does not exist");
			const other = op.direction === "up" ? index - 1 : index + 1;
			if (other < 0 || other >= target.slots.length) return [];
			return swapSlots(cst, target, index, other);
		}
	}
}

export const jsonAdapter: DataDocumentAdapter = {
	format: "json",

	parse(source: string): ParseResult {
		const trimmed = source.trim();
		// Explicit policy: blank source is the valid empty-editor state (null),
		// not a syntax error. It is saveable even when "allow invalid source"
		// is off; UI emptiness and JSON syntax validity are separate concepts.
		if (trimmed.length === 0) {
			const state: JsonState = { cst: { source, root: null, duplicateKeys: [] }, edited: false };
			return {
				ok: true,
				document: { format: "json", value: null, raw: state },
				diagnostics: [],
			};
		}
		try {
			// JSON.parse is the validator (and gives the familiar messages);
			// the CST keeps the exact text that tree edits splice into, so
			// key order, number literals (even 1e400 or 2^53+1) and escapes
			// survive untouched.
			const value = JSON.parse(source) as unknown;
			let cst: JsonCst;
			try {
				cst = parseJsonCst(source);
			} catch {
				// Valid JSON the CST cannot hold (e.g. nesting deeper than the
				// call stack): keep it editable and saveable as source.
				return {
					ok: true,
					document: { format: "json", value, treeSupported: false, raw: { cst: { source, root: null, duplicateKeys: [] }, edited: false } },
					diagnostics: [
						createDiagnostic({
							severity: "warning",
							source: "parser",
							message: "Tree editing disabled: this JSON is nested too deeply for the tree. Use source mode; saving works normally.",
						}),
					],
				};
			}
			const state: JsonState = { cst, edited: false };
			if (cst.duplicateKeys.length > 0) {
				return {
					ok: true,
					document: { format: "json", value, treeSupported: false, raw: state },
					diagnostics: [
						createDiagnostic({
							severity: "warning",
							source: "parser",
							message: `Tree editing disabled: duplicate object member(s) ${cst.duplicateKeys.slice(0, 3).map((k) => JSON.stringify(k)).join(", ")} cannot be addressed by key. Use source mode or normalize explicitly.`,
						}),
					],
				};
			}
			return {
				ok: true,
				document: { format: "json", value, raw: state },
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
		// A source-only document's value has lost information (collapsed
		// duplicate keys); its source text is the only faithful copy.
		if (document.treeSupported === false) {
			throw new Error("Cannot serialize a source-only JSON document; edit it in source mode");
		}
		const state = getJsonState(document);
		let text: string;
		if (state.edited && !state.generatedRoot) {
			// A tree edit: the spliced source is the result. Untouched text,
			// key order and literals stay exactly as they were.
			text = state.cst.source;
		} else {
			// Explicit Format (or a document created from blank source):
			// reformat with the configured indent, keeping literals.
			// A document just created from blank source is indented but never
			// sorted: sorting applies only to the explicit Format action.
			const sortKeys = !state.edited && options.jsonSortKeysOnFormat === true;
			text = formatJsonCst(state.cst, indentUnitOf(options), sortKeys);
		}
		if (options.jsonTrailingNewline && !text.endsWith("\n")) text += eolOf(state.cst.source);
		return { text };
	},

	buildTree(document: ParsedDocument, expanded: TreeExpansion, maxRows = Infinity): TreeNode[] {
		if (document.treeSupported === false) return [];
		return buildJsonCstTree(getJsonState(document).cst, expanded, maxRows);
	},

	getValue(document: ParsedDocument, path: DataPath): unknown {
		return getAt(document.value, path);
	},

	applyOperation(document: ParsedDocument, operation: DataOperation): OperationResult {
		const diagnostics: NodeDiagnostic[] = [];
		if (document.treeSupported === false) {
			const message = "Tree editing is disabled for this document (duplicate keys or nesting too deep); use source mode";
			return {
				ok: false,
				document,
				diagnostics: [createDiagnostic({ severity: "error", source: "operation", message })],
				reason: message,
			};
		}
		try {
			const state = getJsonState(document);
			const { cst } = state;
			let op = operation;
			let lossiness: OperationResult["lossiness"];
			let previousLiteral: string | undefined;
			if (op.type === "convert-node") {
				const current = assertExistingJsonPath(document.value, op.path, "Convert path");
				// Same type: nothing to do, and the subtree's text is kept as is.
				// Marked edited so serialize returns the text instead of reformatting.
				if (classifyValue(current) === op.nextType) {
					return { ok: true, document: { ...document, raw: { ...state, edited: true } }, diagnostics };
				}
				const node = findCstNode(cst, op.path);
				if (node?.type === "number") previousLiteral = nodeText(cst, node);
				const converted = convertJsonValue(current, op.nextType, previousLiteral);
				if (converted.lossy) {
					const container = current !== null && typeof current === "object";
					lossiness = {
						level: "warn",
						reason: container
							? "This conversion removes all child values."
							: "This conversion loses part or all of the original value.",
					};
					diagnostics.push(createDiagnostic({
						severity: "warning",
						source: "operation",
						message: container ? "Conversion discarded child values" : "Conversion discarded scalar content",
						path: op.path,
					}));
				}
				op = { type: "set-value", path: op.path, value: converted.value };
			}
			const next = applyOperationToValue(document.value, op);
			let source: string;
			let generatedRoot = false;
			if (!cst.root) {
				if (op.type !== "set-value" || op.path.segments.length > 0) {
					throw new Error("Cannot edit inside an empty document");
				}
				source = JSON.stringify(op.value) ?? "null";
				generatedRoot = true;
			} else {
				source = applyTextEdits(cst.source, operationEdits(cst, document.value, op, detectIndentUnit(cst.source)));
			}
			// Independent check: the spliced text must decode to exactly the
			// value the operation describes, or the edit is refused.
			const decoded = JSON.parse(source) as unknown;
			if (!jsonValuesEqual(decoded, next)) {
				throw new Error("Internal error: the edited text does not match the requested change; nothing was changed");
			}
			const nextState: JsonState = {
				cst: parseJsonCst(source),
				edited: true,
				generatedRoot: generatedRoot || state.generatedRoot === true,
			};
			return {
				ok: true,
				document: { format: "json", value: next, raw: nextState },
				diagnostics,
				lossiness,
				previousLiteral,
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

function convertJsonValue(
	current: unknown, nextType: StructuredValueType, literal: string | undefined,
): PreservedConversion {
	if (literal !== undefined) {
		// Keep exact digits for strings. For booleans, test the significand
		// directly so nonzero values such as 1e-400 never round down to false.
		if (nextType === "string") return { value: literal, lossy: false };
		if (nextType === "boolean") {
			return { value: /[1-9]/.test(literal.split(/[eE]/, 1)[0] ?? ""), lossy: literal !== "0" && literal !== "1" };
		}
	}
	const converted = convertScalarPreserving(current, nextType);
	if (Array.isArray(current)) return { ...converted, lossy: current.length > 0 };
	if (current !== null && typeof current === "object") return { ...converted, lossy: Object.keys(current).length > 0 };
	return converted;
}

function applyOperationToValue(root: unknown, op: Exclude<DataOperation, { type: "convert-node" }>): unknown {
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

export function getCanonicalIdAt(_document: ParsedDocument, path: DataPath): string {
	return pathToCanonicalId(path);
}

export type { DataPathSegment };
