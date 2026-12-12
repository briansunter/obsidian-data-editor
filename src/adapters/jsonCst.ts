/**
 * A minimal concrete syntax tree for JSON that records source offsets.
 *
 * Tree edits are applied as text splices on the original source, so
 * untouched members keep their order (including integer-like keys, which a
 * plain JS object would hoist), their number literals (no binary64
 * rounding), their string escapes, and their whitespace. Only call
 * `parseJsonCst` on text that `JSON.parse` has already accepted.
 */

import { pathAppend, pathRoot, pathToCanonicalId, type DataPath } from "../model/path";
import {
	searchTextFor,
	valuePreview,
	visitChildren,
	type DataNodeKind,
	type TreeExpansion,
	type TreeNode,
	type ValueType,
} from "../model/tree";

interface CstSpan {
	/** Start offset (inclusive). */
	offset: number;
	/** End offset (exclusive). */
	end: number;
}

export interface CstMember extends CstSpan {
	key: string;
	keyOffset: number;
	keyEnd: number;
	value: CstNode;
}

export type CstNode =
	| (CstSpan & { type: "object"; members: CstMember[] })
	| (CstSpan & { type: "array"; items: CstNode[] })
	| (CstSpan & { type: "string" })
	| (CstSpan & { type: "number" })
	| (CstSpan & { type: "boolean" })
	| (CstSpan & { type: "null" });

export interface JsonCst {
	source: string;
	/** Null for a blank document. */
	root: CstNode | null;
	/** Keys that occur more than once in the same object. */
	duplicateKeys: string[];
}

function isWs(code: number): boolean {
	return code === 32 || code === 9 || code === 10 || code === 13;
}

const NUMBER_TOKEN = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

export function parseJsonCst(source: string): JsonCst {
	const duplicateKeys: string[] = [];
	let pos = 0;
	const len = source.length;

	const skipWs = (): void => {
		while (pos < len && isWs(source.charCodeAt(pos))) pos += 1;
	};
	const fail = (): never => {
		throw new Error(`Invalid JSON at offset ${pos}`);
	};
	const scanString = (): number => {
		// Returns the end offset; pos is at the opening quote.
		let i = pos + 1;
		while (i < len) {
			const ch = source.charCodeAt(i);
			if (ch === 92) {
				i += 2;
				continue;
			}
			if (ch === 34) return i + 1;
			i += 1;
		}
		return fail();
	};

	const parseValue = (): CstNode => {
		skipWs();
		const start = pos;
		const ch = source[pos];
		if (ch === "{") return parseObject();
		if (ch === "[") return parseArray();
		if (ch === '"') {
			pos = scanString();
			return { type: "string", offset: start, end: pos };
		}
		if (source.startsWith("true", pos) || source.startsWith("false", pos)) {
			pos += ch === "t" ? 4 : 5;
			return { type: "boolean", offset: start, end: pos };
		}
		if (source.startsWith("null", pos)) {
			pos += 4;
			return { type: "null", offset: start, end: pos };
		}
		NUMBER_TOKEN.lastIndex = pos;
		const m = NUMBER_TOKEN.exec(source);
		if (!m || m[0].length === 0) return fail();
		pos += m[0].length;
		return { type: "number", offset: start, end: pos };
	};

	const parseObject = (): CstNode => {
		const start = pos;
		pos += 1;
		const members: CstMember[] = [];
		const seen = new Set<string>();
		skipWs();
		if (source[pos] === "}") {
			pos += 1;
			return { type: "object", offset: start, end: pos, members };
		}
		for (;;) {
			skipWs();
			if (source[pos] !== '"') fail();
			const keyOffset = pos;
			const keyEnd = scanString();
			const key = JSON.parse(source.slice(keyOffset, keyEnd)) as string;
			if (seen.has(key) && !duplicateKeys.includes(key)) duplicateKeys.push(key);
			seen.add(key);
			pos = keyEnd;
			skipWs();
			if (source[pos] !== ":") fail();
			pos += 1;
			const value = parseValue();
			members.push({ key, keyOffset, keyEnd, value, offset: keyOffset, end: value.end });
			skipWs();
			if (source[pos] === ",") {
				pos += 1;
				continue;
			}
			if (source[pos] === "}") {
				pos += 1;
				return { type: "object", offset: start, end: pos, members };
			}
			fail();
		}
	};

	const parseArray = (): CstNode => {
		const start = pos;
		pos += 1;
		const items: CstNode[] = [];
		skipWs();
		if (source[pos] === "]") {
			pos += 1;
			return { type: "array", offset: start, end: pos, items };
		}
		for (;;) {
			items.push(parseValue());
			skipWs();
			if (source[pos] === ",") {
				pos += 1;
				continue;
			}
			if (source[pos] === "]") {
				pos += 1;
				return { type: "array", offset: start, end: pos, items };
			}
			fail();
		}
	};

	skipWs();
	if (pos >= len) return { source, root: null, duplicateKeys };
	const root = parseValue();
	skipWs();
	if (pos !== len) fail();
	return { source, root, duplicateKeys };
}

/** Raw text of a node. */
export function nodeText(cst: JsonCst, node: CstSpan): string {
	return cst.source.slice(node.offset, node.end);
}

/** Decoded JS value of a node (numbers round as JSON.parse does). */
export function nodeValue(cst: JsonCst, node: CstNode): unknown {
	return JSON.parse(nodeText(cst, node)) as unknown;
}

export function findCstNode(cst: JsonCst, path: DataPath): CstNode | null {
	let node = cst.root;
	for (const seg of path.segments) {
		if (!node) return null;
		if (seg.type === "document") continue;
		if (seg.type === "key") {
			if (node.type !== "object") return null;
			node = node.members.find((member) => member.key === seg.key)?.value ?? null;
		} else {
			if (node.type !== "array") return null;
			node = node.items[seg.index] ?? null;
		}
	}
	return node;
}

// ---------------------------------------------------------------- tree rows

function valueTypeOf(node: CstNode): ValueType {
	if (node.type === "boolean") return "boolean";
	return node.type;
}

export function buildJsonCstTree(cst: JsonCst, expanded: TreeExpansion, maxRows = Infinity): TreeNode[] {
	const rows: TreeNode[] = [];
	const root = cst.root;
	if (!root || maxRows <= 0) {
		if (!root && maxRows > 0) {
			// Blank document: a single null root row, as before.
			rows.push({
				id: pathToCanonicalId(pathRoot("json")),
				path: pathRoot("json"),
				parentId: null,
				depth: 0,
				kind: "scalar",
				key: null,
				index: null,
				valueType: "null",
				valuePreview: "null",
				searchText: "null",
				childCount: 0,
				expandable: false,
			});
		}
		return rows;
	}
	const walk = (
		node: CstNode,
		path: DataPath,
		parentId: string | null,
		depth: number,
		key: string | null,
		index: number | null,
	): void => {
		const id = pathToCanonicalId(path);
		const valueType = valueTypeOf(node);
		const childCount =
			node.type === "object" ? node.members.length : node.type === "array" ? node.items.length : 0;
		const kind: DataNodeKind = node.type === "object" ? "object" : node.type === "array" ? "array" : "scalar";
		let preview: string;
		let search: string;
		if (node.type === "object") {
			preview = `{${childCount}}`;
			search = "";
		} else if (node.type === "array") {
			preview = `[${childCount}]`;
			search = "";
		} else if (node.type === "number") {
			// Show the literal, not its binary64 rounding.
			preview = nodeText(cst, node);
			search = preview;
		} else {
			const value = nodeValue(cst, node);
			preview = valuePreview(value, valueType);
			search = searchTextFor(value, valueType);
		}
		const row: TreeNode = {
			id,
			path,
			parentId,
			depth,
			kind,
			key,
			index,
			valueType,
			valuePreview: preview,
			searchText: search,
			childCount,
			expandable: kind !== "scalar",
		};
		rows.push(row);
		if (rows.length >= maxRows || !visitChildren(row, expanded)) return;
		if (node.type === "array") {
			for (let i = 0; i < node.items.length && rows.length < maxRows; i++) {
				const item = node.items[i];
				if (item) walk(item, pathAppend(path, { type: "index", index: i }), id, depth + 1, null, i);
			}
		} else if (node.type === "object") {
			for (const member of node.members) {
				if (rows.length >= maxRows) break;
				walk(member.value, pathAppend(path, { type: "key", key: member.key }), id, depth + 1, member.key, null);
			}
		}
	};
	walk(root, pathRoot("json"), null, 0, null, null);
	return rows;
}

// ---------------------------------------------------------------- formatting

/** Full reformat (the explicit Format action), keeping literals and key order unless sorting. */
export function formatJsonCst(cst: JsonCst, indentUnit: string, sortKeys: boolean): string {
	if (!cst.root) return "null";
	const nl = eolOf(cst.source);
	const fmt = (node: CstNode, indent: string): string => {
		const inner = indent + indentUnit;
		if (node.type === "object") {
			if (node.members.length === 0) return "{}";
			const members = sortKeys
				? [...node.members].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
				: node.members;
			const parts = members.map(
				(m) => `${inner}${cst.source.slice(m.keyOffset, m.keyEnd)}: ${fmt(m.value, inner)}`,
			);
			return `{${nl}${parts.join(`,${nl}`)}${nl}${indent}}`;
		}
		if (node.type === "array") {
			if (node.items.length === 0) return "[]";
			return `[${nl}${node.items.map((item) => inner + fmt(item, inner)).join(`,${nl}`)}${nl}${indent}]`;
		}
		return nodeText(cst, node);
	};
	return fmt(cst.root, "");
}

// ---------------------------------------------------------------- splices

export interface TextEdit {
	offset: number;
	length: number;
	text: string;
}

export function applyTextEdits(source: string, edits: TextEdit[]): string {
	let out = source;
	for (const edit of [...edits].sort((a, b) => b.offset - a.offset)) {
		out = out.slice(0, edit.offset) + edit.text + out.slice(edit.offset + edit.length);
	}
	return out;
}

/** Indentation of the line containing `offset`. */
export function lineIndent(source: string, offset: number): string {
	const lineStart = source.lastIndexOf("\n", offset - 1) + 1;
	const m = /^[ \t]*/.exec(source.slice(lineStart));
	return m ? m[0] : "";
}

/** Whitespace immediately before `offset`. */
function wsBefore(source: string, offset: number): string {
	let i = offset;
	while (i > 0 && isWs(source.charCodeAt(i - 1))) i -= 1;
	return source.slice(i, offset);
}

/** Whether the document's value spans several lines (a trailing newline alone doesn't count). */
export function isMultilineDocument(cst: JsonCst): boolean {
	return cst.root !== null && nodeText(cst, cst.root).includes("\n");
}

/** Line ending used by the document (CRLF files stay CRLF). */
export function eolOf(source: string): string {
	return source.includes("\r\n") ? "\r\n" : "\n";
}

/** Serialize a new value for insertion at an indentation level. */
export function renderValue(
	value: unknown,
	multiline: boolean,
	baseIndent: string,
	indentUnit: string,
	eol = "\n",
): string {
	const text = multiline ? JSON.stringify(value, null, indentUnit) : JSON.stringify(value);
	if (text === undefined) throw new Error("Value cannot be written as JSON");
	return multiline ? text.replace(/\n/g, `${eol}${baseIndent}`) : text;
}

export interface SlotContainer {
	container: Extract<CstNode, { type: "object" } | { type: "array" }>;
	slots: CstSpan[];
}

export function slotsOf(node: CstNode): SlotContainer | null {
	if (node.type === "object") return { container: node, slots: node.members };
	if (node.type === "array") return { container: node, slots: node.items };
	return null;
}

/**
 * Insert a member (object) or item (array) whose text is produced by
 * `render` for the chosen indentation, at slot `index`.
 */
export function insertSlot(
	cst: JsonCst,
	target: SlotContainer,
	index: number,
	indentUnit: string,
	render: (multiline: boolean, memberIndent: string) => string,
): TextEdit {
	const { source } = cst;
	const { container, slots } = target;
	const n = slots.length;
	if (n === 0) {
		// A new document ("{}" created from an empty file) grows indented;
		// a compact nested container stays compact.
		const multiline = isMultilineDocument(cst) || container === cst.root;
		const containerIndent = lineIndent(source, container.offset);
		const memberIndent = containerIndent + indentUnit;
		const eol = eolOf(source);
		const text = multiline
			? `${eol}${memberIndent}${render(true, memberIndent)}${eol}${containerIndent}`
			: render(false, "");
		return { offset: container.offset + 1, length: container.end - 1 - (container.offset + 1), text };
	}
	const anchor = index < n ? slots[index] : slots[n - 1];
	if (!anchor) throw new Error("Insert position is out of range");
	const ws = wsBefore(source, anchor.offset);
	const multiline = ws.includes("\n");
	const memberIndent = multiline ? ws.slice(ws.lastIndexOf("\n") + 1) : lineIndent(source, anchor.offset);
	const member = render(multiline, memberIndent);
	// Whitespace between existing members (after a comma), which can differ
	// from the whitespace after the opening bracket in compact text.
	const second = slots[1];
	const between = second ? wsBefore(source, second.offset) : ws;
	if (index < n) return { offset: anchor.offset, length: 0, text: `${member},${index === 0 ? between : ws}` };
	return { offset: anchor.end, length: 0, text: `,${between}${member}` };
}

export function deleteSlot(cst: JsonCst, target: SlotContainer, index: number): TextEdit {
	const { container, slots } = target;
	const slot = slots[index];
	if (!slot) throw new Error("Delete position is out of range");
	if (slots.length === 1) {
		return { offset: container.offset + 1, length: container.end - 1 - (container.offset + 1), text: "" };
	}
	const next = slots[index + 1];
	if (next) return { offset: slot.offset, length: next.offset - slot.offset, text: "" };
	const prev = slots[index - 1];
	if (!prev) throw new Error("Delete position is out of range");
	return { offset: prev.end, length: slot.end - prev.end, text: "" };
}

export function swapSlots(cst: JsonCst, target: SlotContainer, a: number, b: number): TextEdit[] {
	const first = target.slots[Math.min(a, b)];
	const second = target.slots[Math.max(a, b)];
	if (!first || !second) return [];
	return [
		{ offset: first.offset, length: first.end - first.offset, text: nodeText(cst, second) },
		{ offset: second.offset, length: second.end - second.offset, text: nodeText(cst, first) },
	];
}

/** Separator between a key and its value, copied from the object's own style. */
export function memberSeparator(cst: JsonCst, node: Extract<CstNode, { type: "object" }>, preferred?: CstMember): string {
	const sample = preferred ?? node.members[0];
	if (!sample) return ": ";
	return cst.source.slice(sample.keyEnd, sample.value.offset);
}
