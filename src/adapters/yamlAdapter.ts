import {
	Document,
	isAlias,
	isMap,
	isPair,
	isScalar,
	isSeq,
	LineCounter,
	parseAllDocuments,
	Scalar,
	YAMLMap,
	YAMLSeq,
	type Node,
	type Pair,
	type ParsedNode,
	type YAMLError,
} from "yaml";
import type {
	DataDocumentAdapter,
	OperationResult,
	ParseResult,
	ParsedDocument,
	SerializeOptions,
	SerializeResult,
} from "./DataDocumentAdapter";
import type { TreeNode, NodeMetadata, ValueType, DataNodeKind } from "../model/tree";
import { classifyValue, valuePreview as scalarPreview } from "../model/tree";
import {
	pathAppend,
	pathLast,
	pathParent,
	pathRoot,
	pathToCanonicalId,
	type DataPath,
} from "../model/path";
import { emptyValueForType, type DataOperation } from "../model/operations";
import {
	createDiagnostic,
	type NodeDiagnostic,
	type SourceLocation,
} from "../model/diagnostics";

function yamlErrorLocation(err: YAMLError): SourceLocation | undefined {
	const offset = err.pos?.[0];
	const lp = err.linePos?.[0];
	if (offset === undefined && !lp) return undefined;
	return { offset, line: lp?.line, column: lp?.col };
}

interface YamlState {
	documents: Document[];
	activeIndex: number;
	version: number;
}

function getState(document: ParsedDocument): YamlState {
	return document.raw as YamlState;
}

function activeDocument(state: YamlState): Document | null {
	return state.documents[state.activeIndex] ?? null;
}

function makeParsedDocument(state: YamlState): ParsedDocument {
	const active = activeDocument(state);
	const value = active ? (active.toJS({ maxAliasCount: -1 }) as unknown) : null;
	return {
		format: "yaml",
		value,
		raw: { ...state, version: state.version + 1 },
		documentCount: state.documents.length,
		activeDocumentIndex: state.activeIndex,
	};
}

function dataPathSegments(path: DataPath): (string | number)[] {
	const out: (string | number)[] = [];
	for (const seg of path.segments) {
		if (seg.type === "document") continue;
		if (seg.type === "key") out.push(seg.key);
		else out.push(seg.index);
	}
	return out;
}

export const yamlAdapter: DataDocumentAdapter = {
	format: "yaml",

	parse(source: string): ParseResult {
		try {
			const lineCounter = new LineCounter();
			const documents = parseAllDocuments(source, { lineCounter });
			const diagnostics: NodeDiagnostic[] = [];
			let hasFatalError = false;
			documents.forEach((doc, i) => {
				for (const err of doc.errors) {
					hasFatalError = true;
					diagnostics.push(
						createDiagnostic({
							severity: "error",
							source: "parser",
							message: documents.length > 1 ? `[doc ${i + 1}] ${err.message}` : err.message,
							location: yamlErrorLocation(err),
						}),
					);
				}
				for (const warn of doc.warnings) {
					diagnostics.push(
						createDiagnostic({
							severity: "warning",
							source: "parser",
							message: documents.length > 1 ? `[doc ${i + 1}] ${warn.message}` : warn.message,
							location: yamlErrorLocation(warn),
						}),
					);
				}
			});
			if (hasFatalError) {
				return { ok: false, document: null, diagnostics };
			}
			const docList = documents.length > 0 ? documents : [new Document(null)];
			const state: YamlState = { documents: docList, activeIndex: 0, version: 0 };
			return { ok: true, document: makeParsedDocument(state), diagnostics };
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return {
				ok: false,
				document: null,
				diagnostics: [createDiagnostic({ severity: "error", source: "parser", message })],
			};
		}
	},

	serialize(document: ParsedDocument, _options: SerializeOptions): SerializeResult {
		const state = getState(document);
		const parts = state.documents.map((doc) => {
			forceBlockStyle(doc.contents);
			return doc.toString();
		});
		const text = parts.length > 1 ? parts.join("") : parts[0] ?? "";
		return { text };
	},

	buildTree(document: ParsedDocument, expanded: Set<string>): TreeNode[] {
		const state = getState(document);
		const doc = activeDocument(state);
		if (!doc) return [];
		return buildYamlTree(doc.contents, expanded);
	},

	getValue(document: ParsedDocument, path: DataPath): unknown {
		const state = getState(document);
		const doc = activeDocument(state);
		if (!doc) return undefined;
		const segs = dataPathSegments(path);
		if (segs.length === 0) return doc.toJS({ maxAliasCount: -1 }) as unknown;
		const node = doc.getIn(segs, true);
		if (isScalar(node)) return node.value;
		if (isAlias(node)) return `*${node.source}`;
		if (node === undefined) return undefined;
		const maybe = doc.getIn(segs);
		return maybe;
	},

	applyOperation(document: ParsedDocument, operation: DataOperation): OperationResult {
		const state = getState(document);
		const doc = activeDocument(state);
		const diagnostics: NodeDiagnostic[] = [];
		if (!doc) {
			return {
				ok: false,
				document,
				diagnostics: [createDiagnostic({ severity: "error", source: "operation", message: "No active YAML document" })],
				reason: "No active document",
			};
		}
		try {
			const lossy = applyYamlOperation(doc, operation, diagnostics);
			const nextState: YamlState = { ...state, version: state.version + 1 };
			return {
				ok: true,
				document: makeParsedDocument(nextState),
				diagnostics,
				lossiness: lossy ?? undefined,
			};
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			diagnostics.push(createDiagnostic({ severity: "error", source: "operation", message }));
			return { ok: false, document, diagnostics, reason: message };
		}
	},
};

function forceBlockStyle(node: Node | null | undefined): void {
	if (!node) return;
	if (isMap(node)) {
		node.flow = false;
		for (const item of node.items) {
			forceBlockStyle(item.value as Node | null | undefined);
		}
		return;
	}
	if (isSeq(node)) {
		node.flow = false;
		for (const item of node.items) {
			forceBlockStyle(item as Node | null | undefined);
		}
	}
}

function buildYamlTree(root: Node | null, expanded: Set<string>): TreeNode[] {
	const rows: TreeNode[] = [];
	walkNode(root, pathRoot("yaml"), null, 0, null, null, undefined, expanded, rows);
	return rows;
}

function nodeMetadata(node: Node | null | undefined, _pair?: Pair | null): NodeMetadata | undefined {
	const meta: NodeMetadata = {};
	let any = false;
	if (node && (isScalar(node) || isMap(node) || isSeq(node))) {
		if (node.anchor) {
			meta.anchor = node.anchor;
			any = true;
		}
		if (typeof node.tag === "string" && node.tag.length > 0) {
			meta.tag = node.tag;
			any = true;
		}
		const before = combineComments(node.commentBefore, node.comment);
		if (before) {
			meta.hasComment = true;
			meta.commentText = before;
			any = true;
		}
	}
	if (node && isAlias(node)) {
		meta.alias = node.source;
		any = true;
	}
	return any ? meta : undefined;
}

function combineComments(before?: string | null, inline?: string | null): string | null {
	const parts: string[] = [];
	if (before) parts.push(before.trim());
	if (inline) parts.push(inline.trim());
	if (parts.length === 0) return null;
	return parts.join(" / ");
}

function classifyYamlNode(node: Node | null | undefined): { kind: DataNodeKind; valueType: ValueType } {
	if (!node) return { kind: "scalar", valueType: "null" };
	if (isMap(node)) return { kind: "object", valueType: "object" };
	if (isSeq(node)) return { kind: "array", valueType: "array" };
	if (isScalar(node)) {
		const v = node.value;
		const vt = classifyValue(v);
		return { kind: "scalar", valueType: vt === "object" || vt === "array" ? "string" : vt };
	}
	if (isAlias(node)) return { kind: "scalar", valueType: "string" };
	return { kind: "scalar", valueType: "null" };
}

function previewYamlNode(node: Node | null | undefined): string {
	if (!node) return "null";
	if (isMap(node)) return `{${node.items.length}}`;
	if (isSeq(node)) return `[${node.items.length}]`;
	if (isScalar(node)) {
		const vt = classifyValue(node.value);
		return scalarPreview(node.value, vt === "object" || vt === "array" ? "string" : vt);
	}
	if (isAlias(node)) return `*${node.source}`;
	return "?";
}

function childCountOfYamlNode(node: Node | null | undefined): number {
	if (!node) return 0;
	if (isMap(node)) return node.items.length;
	if (isSeq(node)) return node.items.length;
	return 0;
}

function walkNode(
	node: Node | null | undefined,
	path: DataPath,
	parentId: string | null,
	depth: number,
	key: string | null,
	index: number | null,
	pair: Pair | undefined,
	expanded: Set<string>,
	out: TreeNode[],
): void {
	const id = pathToCanonicalId(path);
	const { kind, valueType } = classifyYamlNode(node);
	const cc = childCountOfYamlNode(node);
	const expandable = kind === "object" || kind === "array";
	out.push({
		id,
		path,
		parentId,
		depth,
		kind,
		key,
		index,
		valueType,
		valuePreview: previewYamlNode(node),
		childCount: cc,
		expandable,
		metadata: nodeMetadata(node, pair),
	});
	if (!expandable || cc === 0) return;
	if (!expanded.has(id)) return;
	if (node && isMap(node)) {
		for (const item of node.items) {
			const k = stringifyPairKey(item);
			walkNode(
				item.value as Node | null | undefined,
				pathAppend(path, { type: "key", key: k }),
				id,
				depth + 1,
				k,
				null,
				item,
				expanded,
				out,
			);
		}
	} else if (node && isSeq(node)) {
		node.items.forEach((child, i) => {
			walkNode(
				child as Node | null | undefined,
				pathAppend(path, { type: "index", index: i }),
				id,
				depth + 1,
				null,
				i,
				undefined,
				expanded,
				out,
			);
		});
	}
}

function stringifyPairKey(pair: Pair): string {
	const k = pair.key;
	if (k === null || k === undefined) return "null";
	if (isScalar(k)) {
		const value = k.value;
		if (value === null || value === undefined) return "null";
		if (typeof value === "string") return value;
		if (typeof value === "number" || typeof value === "boolean") return String(value);
		return JSON.stringify(value);
	}
	if (typeof k === "string") return k;
	if (typeof k === "number" || typeof k === "boolean") return String(k);
	return JSON.stringify(k);
}

type LossyInfo = { level: "warn" | "error"; reason: string };

function isContainerValue(v: unknown): boolean {
	return v !== null && typeof v === "object";
}

function applyYamlOperation(doc: Document, op: DataOperation, diagnostics: NodeDiagnostic[]): LossyInfo | null {
	switch (op.type) {
		case "set-value": {
			const segs = dataPathSegments(op.path);
			if (segs.length === 0) {
				// Root replacement: doc.setIn([], ...) and bare-object assignment leave
				// raw JS in doc.contents which yaml's serializer rejects ("Tag not resolved").
				// createNode wraps the value in proper Scalar/YAMLMap/YAMLSeq nodes.
				const wasEmpty = doc.contents === null;
				if (isScalar(doc.contents) && !isContainerValue(op.value)) {
					(doc.contents).value = op.value as Scalar["value"];
					return null;
				}
				doc.contents = doc.createNode(op.value) as ParsedNode;
				if (wasEmpty) return null;
				return { level: "warn", reason: "Replacing the root may drop top-level comments" };
			}
			const node = doc.getIn(segs, true) as Node | null;
			if (isScalar(node)) {
				node.value = op.value as Scalar["value"];
				return null;
			}
			doc.setIn(segs, op.value);
			return { level: "warn", reason: "Replacing a non-scalar may drop comments or styling" };
		}
		case "rename-key": {
			const last = pathLast(op.path);
			if (!last || last.type !== "key") throw new Error("Cannot rename a non-object key");
			const parentPath = pathParent(op.path);
			if (!parentPath) throw new Error("Cannot rename root");
			const parentSegs = dataPathSegments(parentPath);
			const parent = parentSegs.length === 0 ? (doc.contents) : (doc.getIn(parentSegs, true) as Node | null);
			if (!isMap(parent)) throw new Error("Parent is not a map");
			const map = parent;
			const item = map.items.find((p) => stringifyPairKey(p) === last.key);
			if (!item) throw new Error(`Key "${last.key}" not found`);
			if (last.key === op.nextKey) return null;
			if (map.items.some((p) => stringifyPairKey(p) === op.nextKey)) {
				throw new Error(`Key "${op.nextKey}" already exists`);
			}
			if (isScalar(item.key)) {
				(item.key).value = op.nextKey;
			} else {
				item.key = op.nextKey;
			}
			return null;
		}
		case "insert-child": {
			const parentSegs = dataPathSegments(op.parentPath);
			const parent = parentSegs.length === 0 ? (doc.contents) : (doc.getIn(parentSegs, true) as Node | null);
			if (isSeq(parent)) {
				const created = doc.createNode(op.value) as ParsedNode;
				const idx = resolveSeqInsertIndex(parent, op.position, op.referencePath);
				parent.items.splice(idx, 0, created);
				return null;
			}
			if (isMap(parent)) {
				if (!op.key) throw new Error("Object insert requires a key");
				if (parent.items.some((p) => stringifyPairKey(p) === op.key)) {
					throw new Error(`Key "${op.key}" already exists`);
				}
				const pair = doc.createPair(op.key, op.value);
				const idx = resolveMapInsertIndex(parent, op.position, op.referencePath);
				parent.items.splice(idx, 0, pair);
				return null;
			}
			throw new Error("Cannot insert into a non-collection");
		}
		case "delete-node": {
			const last = pathLast(op.path);
			const parentPath = pathParent(op.path);
			if (!last || !parentPath) throw new Error("Cannot delete root");
			const parentSegs = dataPathSegments(parentPath);
			const parent = parentSegs.length === 0 ? (doc.contents) : (doc.getIn(parentSegs, true) as Node | null);
			if (isSeq(parent) && last.type === "index") {
				parent.items.splice(last.index, 1);
				return null;
			}
			if (isMap(parent) && last.type === "key") {
				const idx = parent.items.findIndex((p) => stringifyPairKey(p) === last.key);
				if (idx < 0) throw new Error(`Key "${last.key}" not found`);
				const removed = parent.items[idx];
				if (removed && hasAliasReferences(doc, removed)) {
					diagnostics.push(
						createDiagnostic({
							severity: "warning",
							source: "operation",
							message: "Deleted node was referenced by an alias",
						}),
					);
				}
				parent.items.splice(idx, 1);
				return null;
			}
			throw new Error("Path/parent type mismatch");
		}
		case "duplicate-node": {
			const last = pathLast(op.path);
			const parentPath = pathParent(op.path);
			if (!last || !parentPath) throw new Error("Cannot duplicate root");
			const parentSegs = dataPathSegments(parentPath);
			const parent = parentSegs.length === 0 ? (doc.contents) : (doc.getIn(parentSegs, true) as Node | null);
			const segs = dataPathSegments(op.path);
			const target = doc.getIn(segs, true) as Node | null;
			const targetJs = (doc.getIn(segs)) ?? null;
			if (isSeq(parent) && last.type === "index") {
				const cloned = doc.createNode(targetJs) as ParsedNode;
				parent.items.splice(last.index + 1, 0, cloned);
				if (target) {
					return { level: "warn", reason: "Duplicate may not preserve comments/anchors" };
				}
				return null;
			}
			if (isMap(parent) && last.type === "key") {
				const idx = parent.items.findIndex((p) => stringifyPairKey(p) === last.key);
				if (idx < 0) throw new Error(`Key "${last.key}" not found`);
				const baseKey = last.key;
				let candidate = `${baseKey}_copy`;
				let n = 2;
				while (parent.items.some((p) => stringifyPairKey(p) === candidate)) {
					candidate = `${baseKey}_copy_${n}`;
					n += 1;
				}
				const pair = doc.createPair(candidate, targetJs);
				parent.items.splice(idx + 1, 0, pair);
				return { level: "warn", reason: "Duplicate may not preserve comments/anchors" };
			}
			throw new Error("Path/parent type mismatch");
		}
		case "move-node": {
			const last = pathLast(op.path);
			const parentPath = pathParent(op.path);
			if (!last || !parentPath) throw new Error("Cannot move root");
			const parentSegs = dataPathSegments(parentPath);
			const parent = parentSegs.length === 0 ? (doc.contents) : (doc.getIn(parentSegs, true) as Node | null);
			if (isSeq(parent) && last.type === "index") {
				const targetIdx = op.direction === "up" ? last.index - 1 : last.index + 1;
				if (targetIdx < 0 || targetIdx >= parent.items.length) return null;
				const a = parent.items[last.index];
				const b = parent.items[targetIdx];
				if (a !== undefined && b !== undefined) {
					parent.items[last.index] = b;
					parent.items[targetIdx] = a;
				}
				return null;
			}
			if (isMap(parent) && last.type === "key") {
				const idx = parent.items.findIndex((p) => stringifyPairKey(p) === last.key);
				if (idx < 0) return null;
				const targetIdx = op.direction === "up" ? idx - 1 : idx + 1;
				if (targetIdx < 0 || targetIdx >= parent.items.length) return null;
				const a = parent.items[idx];
				const b = parent.items[targetIdx];
				if (a !== undefined && b !== undefined) {
					parent.items[idx] = b;
					parent.items[targetIdx] = a;
				}
				return null;
			}
			throw new Error("Path/parent type mismatch");
		}
		case "convert-node": {
			const segs = dataPathSegments(op.path);
			const replacement = emptyValueForType(op.nextType);
			if (segs.length === 0) {
				if (
					isScalar(doc.contents) &&
					(op.nextType === "string" || op.nextType === "number" || op.nextType === "boolean" || op.nextType === "null")
				) {
					(doc.contents).value = replacement as Scalar["value"];
					return null;
				}
				const wasEmpty = doc.contents === null;
				doc.contents = doc.createNode(replacement) as ParsedNode;
				if (wasEmpty) return null;
				return { level: "warn", reason: "Type conversion replaced the root" };
			}
			const node = doc.getIn(segs, true) as Node | null;
			if (
				isScalar(node) &&
				(op.nextType === "string" || op.nextType === "number" || op.nextType === "boolean" || op.nextType === "null")
			) {
				node.value = replacement as Scalar["value"];
				return null;
			}
			doc.setIn(segs, replacement);
			return { level: "warn", reason: "Type conversion replaced the node" };
		}
	}
}

function resolveSeqInsertIndex(
	seq: YAMLSeq,
	position: "before" | "after" | "child-start" | "child-end",
	referencePath: DataPath | undefined,
): number {
	if (position === "child-start") return 0;
	if (position === "child-end" || !referencePath) return seq.items.length;
	const last = pathLast(referencePath);
	if (!last || last.type !== "index") return seq.items.length;
	return position === "before" ? last.index : last.index + 1;
}

function resolveMapInsertIndex(
	map: YAMLMap,
	position: "before" | "after" | "child-start" | "child-end",
	referencePath: DataPath | undefined,
): number {
	if (position === "child-start") return 0;
	if (position === "child-end" || !referencePath) return map.items.length;
	const last = pathLast(referencePath);
	if (!last || last.type !== "key") return map.items.length;
	const idx = map.items.findIndex((p) => stringifyPairKey(p) === last.key);
	if (idx < 0) return map.items.length;
	return position === "before" ? idx : idx + 1;
}

function hasAliasReferences(doc: Document, removed: Pair | Node): boolean {
	const removedNode = isPair(removed) ? (removed.value as Node | null) : (removed);
	if (!removedNode || !(isScalar(removedNode) || isMap(removedNode) || isSeq(removedNode))) return false;
	const anchor = (removedNode).anchor;
	if (!anchor) return false;
	let found = false;
	const visit = (n: Node | null | undefined): void => {
		if (!n || found) return;
		if (isAlias(n) && n.source === anchor) {
			found = true;
			return;
		}
		if (isMap(n)) for (const item of n.items) visit(item.value as Node | null | undefined);
		if (isSeq(n)) for (const child of n.items) visit(child as Node | null | undefined);
	};
	visit(doc.contents);
	return found;
}

export function setActiveDocument(document: ParsedDocument, index: number): ParsedDocument {
	const state = getState(document);
	if (index < 0 || index >= state.documents.length) return document;
	return makeParsedDocument({ ...state, activeIndex: index, version: state.version + 1 });
}

export function addYamlDocument(document: ParsedDocument): ParsedDocument {
	const state = getState(document);
	const newDoc = new Document({});
	const documents = [...state.documents, newDoc];
	return makeParsedDocument({ documents, activeIndex: documents.length - 1, version: state.version + 1 });
}

export function removeYamlDocument(document: ParsedDocument, index: number): ParsedDocument {
	const state = getState(document);
	if (state.documents.length <= 1) return document;
	const documents = state.documents.filter((_, i) => i !== index);
	const activeIndex = Math.min(state.activeIndex, documents.length - 1);
	return makeParsedDocument({ documents, activeIndex, version: state.version + 1 });
}
