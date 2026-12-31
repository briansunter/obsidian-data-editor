import {
	Document,
	isAlias,
	isMap,
	isPair,
	isScalar,
	isSeq,
	LineCounter,
	parseAllDocuments,
	parseDocument,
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
import type { TreeExpansion, TreeNode, NodeMetadata, ValueType, DataNodeKind } from "../model/tree";
import { classifyValue, visitChildren, searchTextFor, valuePreview as scalarPreview } from "../model/tree";
import {
	pathAppend,
	pathEquals,
	pathLast,
	pathParent,
	pathRoot,
	pathToCanonicalId,
	type DataPath,
} from "../model/path";
import { convertScalarPreserving, type DataOperation } from "../model/operations";
import { isStableNumberToken } from "../model/numericFidelity";
import {
	createDiagnostic,
	type NodeDiagnostic,
	type SourceLocation,
} from "../model/diagnostics";

const MAX_YAML_ALIAS_COUNT = 100;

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
	preservedEmptySource?: string;
	preservedSource?: string;
	/** Too many alias references to materialize safely: source mode only. */
	aliasLimited?: boolean;
}

function getState(document: ParsedDocument): YamlState {
	return document.raw as YamlState;
}

function activeDocument(state: YamlState): Document | null {
	return state.documents[state.activeIndex] ?? null;
}

function makeParsedDocument(state: YamlState): ParsedDocument {
	const active = activeDocument(state);
	const treeSupported =
		!state.aliasLimited && state.documents.every((document) => yamlNodeSupportsTree(document.contents));
	const value = active && treeSupported
		? (active.toJS({ maxAliasCount: MAX_YAML_ALIAS_COUNT }) as unknown)
		: null;
	return {
		format: "yaml",
		value,
		treeSupported,
		raw: { ...state, version: state.version + 1 },
		documentCount: state.documents.length,
		activeDocumentIndex: state.activeIndex,
	};
}

function yamlNodeSupportsTree(
	node: Node | null | undefined,
	anchors: Set<string> = new Set(),
): boolean {
	if ((isScalar(node) || isMap(node) || isSeq(node)) && node.anchor) {
		if (anchors.has(node.anchor)) return false;
		anchors.add(node.anchor);
	}
	if (isMap(node)) {
		if (node.tag && node.tag !== "!!map" && node.tag !== "tag:yaml.org,2002:map") return false;
		const keys = new Set<string>();
		for (const pair of node.items) {
			if (
				!yamlNodeSupportsTree(pair.key as Node | null | undefined, anchors)
				|| !isScalar(pair.key)
				|| typeof pair.key.value !== "string"
				|| pair.key.value === "<<"
				|| keys.has(pair.key.value)
			) {
				return false;
			}
			keys.add(pair.key.value);
			if (!yamlNodeSupportsTree(pair.value as Node | null | undefined, anchors)) return false;
		}
		return true;
	}
	if (isSeq(node)) {
		if (node.tag && node.tag !== "!!seq" && node.tag !== "tag:yaml.org,2002:seq") return false;
		return node.items.every((item) => yamlNodeSupportsTree(item as Node | null | undefined, anchors));
	}
	if (isScalar(node)) {
		if (typeof node.value === "number") return yamlNumberSupportsTree(node);
		return node.value === null || typeof node.value === "string" || typeof node.value === "boolean";
	}
	return node === null || node === undefined || isAlias(node);
}

function yamlNumberSupportsTree(node: Scalar): boolean {
	const value = node.value;
	if (typeof value !== "number" || !Number.isFinite(value)) return false;
	if (typeof node.source === "string") {
		const decimal = /^[+-]?((?:0|[1-9]\d*)(?:\.\d+)?)(?:[eE][+-]?\d+)?$/.exec(node.source);
		if (!decimal) return false;
		// Same emitted-literal stability policy as JSON: unsafe when the
		// denoted decimal differs from what serialization would emit
		// (covers unsafe integers, over-precise decimals, underflow, and
		// nonzero subnormal rounding).
		if (!isStableNumberToken(node.source)) return false;
	}
	return !Number.isInteger(value) || Number.isSafeInteger(value);
}

/** Specific human-readable reason a YAML node cannot be tree-edited. */
function describeUnsupportedYaml(
	node: Node | null | undefined,
	anchors: Set<string> = new Set(),
): string | null {
	if ((isScalar(node) || isMap(node) || isSeq(node)) && node.anchor) {
		if (anchors.has(node.anchor)) return `duplicate anchor "&${node.anchor}" requires source mode`;
		anchors.add(node.anchor);
	}
	if (isMap(node)) {
		if (node.tag && node.tag !== "!!map" && node.tag !== "tag:yaml.org,2002:map") {
			return `map tag "${node.tag}" requires source mode`;
		}
		const keys = new Set<string>();
		for (const pair of node.items) {
			const keyReason = describeUnsupportedYaml(pair.key as Node | null | undefined, anchors);
			if (keyReason) return keyReason;
			if (!isScalar(pair.key) || typeof pair.key.value !== "string") {
				return "non-string mapping keys require source mode";
			}
			if (pair.key.value === "<<") return 'reserved merge key "<<" requires source mode';
			if (keys.has(pair.key.value)) {
				return `duplicate mapping key ${JSON.stringify(pair.key.value)} requires source mode`;
			}
			keys.add(pair.key.value);
			const valueReason = describeUnsupportedYaml(pair.value as Node | null | undefined, anchors);
			if (valueReason) return valueReason;
		}
		return null;
	}
	if (isSeq(node)) {
		if (node.tag && node.tag !== "!!seq" && node.tag !== "tag:yaml.org,2002:seq") {
			return `sequence tag "${node.tag}" requires source mode`;
		}
		for (const item of node.items) {
			const reason = describeUnsupportedYaml(item as Node | null | undefined, anchors);
			if (reason) return reason;
		}
		return null;
	}
	if (isScalar(node)) {
		if (node.tag === "!!timestamp" || node.tag === "tag:yaml.org,2002:timestamp") {
			return "timestamp values require source mode";
		}
		if (node.value instanceof Date) return "timestamp values require source mode";
		if (typeof node.value === "number" && !yamlNumberSupportsTree(node)) {
			return `precision-unsafe number ${JSON.stringify(node.source ?? node.value)} requires source mode`;
		}
		if (node.value === null || typeof node.value === "string" || typeof node.value === "boolean") {
			if (
				node.tag &&
				!["!!str", "!!int", "!!float", "!!bool", "!!null", "tag:yaml.org,2002:str",
					"tag:yaml.org,2002:int", "tag:yaml.org,2002:float",
					"tag:yaml.org,2002:bool", "tag:yaml.org,2002:null"].includes(node.tag)
			) {
				return `scalar tag "${node.tag}" requires source mode`;
			}
			return null;
		}
		if (typeof node.value === "number") return null;
		return `unsupported scalar of type ${typeof node.value} requires source mode`;
	}
	if (node === null || node === undefined || isAlias(node)) return null;
	return "unsupported YAML node requires source mode";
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

function parseEmptyYamlDocument(source: string): Document {
	const hasDirective = source.split(/\r?\n/).some((line) => line.trimStart().startsWith("%"));
	const separator = source.length > 0 && !source.endsWith("\n") ? "\n" : "";
	const parseSource = hasDirective ? `${source}${separator}---\n` : source;
	return parseDocument(parseSource, { lineCounter: new LineCounter() });
}

function hasOnlyEmptyYamlContent(documents: Document[]): boolean {
	return documents.every((doc) => {
		if (doc.contents === null) return true;
		return isScalar(doc.contents) && doc.contents.value === null && doc.contents.source === "";
	});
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
			let hasMaterializationError = false;
			let aliasLimited = false;
			documents.forEach((doc, index) => {
				if (!yamlNodeSupportsTree(doc.contents)) return;
				try {
					doc.toJS({ maxAliasCount: MAX_YAML_ALIAS_COUNT });
				} catch (error) {
					const detail = error instanceof Error ? error.message : String(error);
					if (/alias count/i.test(detail)) {
						// The alias limit guards against expansion attacks while
						// building the tree; the text itself is valid YAML, so it
						// stays editable and saveable in source mode.
						aliasLimited = true;
						diagnostics.push(createDiagnostic({
							severity: "warning",
							source: "parser",
							message: `${documents.length > 1 ? `[doc ${index + 1}] ` : ""}Tree editing disabled: aliases here expand to more than ${MAX_YAML_ALIAS_COUNT} references, the safety limit against alias-expansion attacks. Edit this file in source mode; saving works normally.`,
						}));
						return;
					}
					hasMaterializationError = true;
					diagnostics.push(createDiagnostic({
						severity: "error",
						source: "parser",
						message: `${documents.length > 1 ? `[doc ${index + 1}] ` : ""}${detail}`,
					}));
				}
			});
			if (hasMaterializationError) {
				return { ok: false, document: null, diagnostics };
			}
			documents.forEach((doc, index) => {
				if (yamlNodeSupportsTree(doc.contents)) return;
				const reason = describeUnsupportedYaml(doc.contents) ?? "unsupported YAML construct";
				diagnostics.push(createDiagnostic({
					severity: "warning",
					source: "parser",
					message: `${documents.length > 1 ? `[doc ${index + 1}] ` : ""}Tree editing disabled (${reason}). Use source mode for this document.`,
				}));
			});
			const hasNoDocuments = documents.length === 0;
			const docList = hasNoDocuments ? [parseEmptyYamlDocument(source)] : documents;
			const preserveEmptySource = hasNoDocuments || hasOnlyEmptyYamlContent(documents);
			const state: YamlState = {
				documents: docList,
				activeIndex: 0,
				version: 0,
				preservedEmptySource: preserveEmptySource ? source : undefined,
				preservedSource: aliasLimited || docList.some((doc) => !yamlNodeSupportsTree(doc.contents))
					? source
					: undefined,
				aliasLimited: aliasLimited || undefined,
			};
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

	selectDocument(document: ParsedDocument, index: number): ParsedDocument {
		const state = getState(document);
		if (index < 0 || index >= state.documents.length) return document;
		return makeParsedDocument({ ...state, activeIndex: index, version: state.version + 1 });
	},

	serialize(document: ParsedDocument, _options: SerializeOptions): SerializeResult {
		const state = getState(document);
		if (state.preservedEmptySource !== undefined) return { text: state.preservedEmptySource };
		if (state.preservedSource !== undefined) return { text: state.preservedSource };
		const parts = state.documents.map((doc) => doc.toString());
		const text = parts.length > 1 ? parts.join("") : parts[0] ?? "";
		return { text };
	},

	buildTree(document: ParsedDocument, expanded: TreeExpansion, maxRows = Infinity): TreeNode[] {
		const state = getState(document);
		const doc = activeDocument(state);
		if (!doc || document.treeSupported === false) return [];
		return buildYamlTree(doc.contents, expanded, maxRows);
	},

	getValue(document: ParsedDocument, path: DataPath): unknown {
		if (path.format !== "yaml" || path.segments.some((segment) => segment.type === "document")) return undefined;
		const state = getState(document);
		const doc = activeDocument(state);
		if (!doc || document.treeSupported === false) return undefined;
		const segs = dataPathSegments(path);
		if (segs.length === 0) return doc.toJS({ maxAliasCount: MAX_YAML_ALIAS_COUNT }) as unknown;
		try {
			assertValidYamlPath(doc, segs);
		} catch {
			return undefined;
		}
		const node = doc.getIn(segs, true);
		if (isScalar(node)) return node.value;
		if (isAlias(node)) return `*${node.source}`;
		if (node === undefined) return undefined;
		if (isMap(node) || isSeq(node)) {
			return node.toJS(doc, { maxAliasCount: MAX_YAML_ALIAS_COUNT }) as unknown;
		}
		return doc.getIn(segs);
	},

	applyOperation(document: ParsedDocument, operation: DataOperation): OperationResult {
		const state = getState(document);
		const active = activeDocument(state);
		const diagnostics: NodeDiagnostic[] = [];
		if (!active) {
			return {
				ok: false,
				document,
				diagnostics: [createDiagnostic({ severity: "error", source: "operation", message: "No active YAML document" })],
				reason: "No active document",
			};
		}
		if (document.treeSupported === false) {
			const message = "Tree Operations require unique string YAML mapping keys; use source mode";
			return {
				ok: false,
				document,
				diagnostics: [createDiagnostic({ severity: "error", source: "operation", message })],
				reason: message,
			};
		}
		try {
			const doc = active.clone();
			if (active.directives?.docEnd && doc.directives) doc.directives.docEnd = true;
			const lossy = applyYamlOperation(doc, operation, diagnostics);
			const documents = [...state.documents];
			documents[state.activeIndex] = doc;
			const nextState: YamlState = {
				...state,
				documents,
				version: state.version + 1,
				preservedEmptySource: undefined,
			};
			return {
				ok: true,
				document: makeParsedDocument(nextState),
				diagnostics,
				lossiness: lossy ?? undefined,
			};
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (error instanceof YamlOperationRefusal) {
				return { ok: false, document, diagnostics, reason: message, lossiness: error.lossiness };
			}
			diagnostics.push(createDiagnostic({ severity: "error", source: "operation", message }));
			return { ok: false, document, diagnostics, reason: message };
		}
	},
};

function buildYamlTree(root: Node | null, expanded: TreeExpansion, maxRows: number): TreeNode[] {
	const rows: TreeNode[] = [];
	if (maxRows > 0) walkNode(root, pathRoot("yaml"), null, 0, null, null, undefined, expanded, rows, maxRows);
	return rows;
}

function nodeMetadata(node: Node | null | undefined, pair?: Pair | null): NodeMetadata | undefined {
	const meta: NodeMetadata = {};
	let any = false;
	// Comments above or beside a mapping key live on the key node, which is
	// where YAML writers usually put them ("# note\nkey: value").
	const key = pair?.key;
	const keyComment = isScalar(key) ? combineComments(key.commentBefore, key.comment) : null;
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
	if (keyComment) {
		meta.hasComment = true;
		meta.commentText = meta.commentText ? `${keyComment}\n${meta.commentText}` : keyComment;
		any = true;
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

function searchTextYamlNode(node: Node | null | undefined): string {
	if (!node) return "null";
	if (isMap(node) || isSeq(node)) return "";
	if (isScalar(node)) {
		const vt = classifyValue(node.value);
		return searchTextFor(node.value, vt === "object" || vt === "array" ? "string" : vt);
	}
	if (isAlias(node)) return `*${node.source}`;
	return "";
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
	expanded: TreeExpansion,
	out: TreeNode[],
	maxRows: number,
): void {
	const id = pathToCanonicalId(path);
	const { kind, valueType } = classifyYamlNode(node);
	const cc = childCountOfYamlNode(node);
	const expandable = kind === "object" || kind === "array";
	const row: TreeNode = {
		id,
		path,
		parentId,
		depth,
		kind,
		key,
		index,
		valueType,
		valuePreview: previewYamlNode(node),
		searchText: searchTextYamlNode(node),
		childCount: cc,
		expandable,
		metadata: nodeMetadata(node, pair),
	};
	out.push(row);
	if (out.length >= maxRows || !visitChildren(row, expanded)) return;
	if (node && isMap(node)) {
		for (const item of node.items) {
			if (out.length >= maxRows) break;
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
				maxRows,
			);
		}
	} else if (node && isSeq(node)) {
		for (let i = 0; i < node.items.length && out.length < maxRows; i++) {
			walkNode(
				node.items[i] as Node | null | undefined,
				pathAppend(path, { type: "index", index: i }),
				id,
				depth + 1,
				null,
				i,
				undefined,
				expanded,
				out,
				maxRows,
			);
		}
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

class YamlOperationRefusal extends Error {
	constructor(message: string, readonly lossiness: LossyInfo) {
		super(message);
	}
}

function isContainerValue(v: unknown): boolean {
	return v !== null && typeof v === "object";
}

function applyYamlOperation(doc: Document, op: DataOperation, diagnostics: NodeDiagnostic[]): LossyInfo | null {
	assertYamlOperationPaths(op);
	if (op.type === "set-value" || op.type === "insert-child") {
		assertNoYamlMergeKeys(op.value);
	}
	if (op.type !== "insert-child") {
		const segs = dataPathSegments(op.path);
		if (segs.length > 0 && !doc.hasIn(segs)) throw new Error("YAML operation target was not found");
	}
	switch (op.type) {
		case "set-value": {
			const segs = dataPathSegments(op.path);
			assertValidYamlPath(doc, segs);
			if (segs.length === 0) {
				// Root replacement: doc.setIn([], ...) and bare-object assignment leave
				// raw JS in doc.contents which yaml's serializer rejects ("Tag not resolved").
				// createNode wraps the value in proper Scalar/YAMLMap/YAMLSeq nodes.
				const wasEmpty = doc.contents === null;
				if (isScalar(doc.contents) && !isContainerValue(op.value)) {
					if (hasIncompatibleScalarTag(doc.contents, op.value)) {
						refuseAliasedAnchorRemoval(doc, doc.contents, diagnostics);
						doc.contents = doc.createNode(op.value);
						return { level: "warn", reason: "Changing the type removes an incompatible YAML tag." };
					}
					setYamlScalarValue(doc.contents, op.value);
					return null;
				}
				refuseAliasedAnchorRemoval(doc, doc.contents, diagnostics);
				doc.contents = doc.createNode(op.value);
				if (wasEmpty) return null;
				return { level: "warn", reason: "Replacing the root may drop top-level comments" };
			}
			const node = doc.getIn(segs, true) as Node | null;
			if (isScalar(node)) {
				if (isContainerValue(op.value)) {
					refuseAliasedAnchorRemoval(doc, node, diagnostics);
					doc.setIn(segs, doc.createNode(op.value));
					return { level: "warn", reason: "Replacing a scalar with a collection may drop comments or styling" };
				}
				if (hasIncompatibleScalarTag(node, op.value)) {
					refuseAliasedAnchorRemoval(doc, node, diagnostics);
					doc.setIn(segs, doc.createNode(op.value));
					return { level: "warn", reason: "Changing the type removes an incompatible YAML tag." };
				}
				setYamlScalarValue(node, op.value);
				return null;
			}
			refuseAliasedAnchorRemoval(doc, node, diagnostics);
			doc.setIn(segs, doc.createNode(op.value));
			return { level: "warn", reason: "Replacing a non-scalar may drop comments or styling" };
		}
		case "rename-key": {
			assertValidYamlPath(doc, dataPathSegments(op.path));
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
			assertSafeYamlTreeKey(op.nextKey);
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
			assertValidYamlPath(doc, parentSegs);
			if ((op.position === "before" || op.position === "after") && !op.referencePath) {
				throw new Error(`${op.position} insertion requires a reference path`);
			}
			if (op.referencePath) {
				const referenceParent = pathParent(op.referencePath);
				if (!referenceParent || !pathEquals(referenceParent, op.parentPath)) {
					throw new Error("Insert reference must be an immediate child of the parent path");
				}
				const referenceSegs = dataPathSegments(op.referencePath);
				assertValidYamlPath(doc, referenceSegs);
				if (!doc.hasIn(referenceSegs)) throw new Error("Insert reference target was not found");
			}
			const parent = parentSegs.length === 0 ? (doc.contents) : (doc.getIn(parentSegs, true) as Node | null);
			if (isSeq(parent)) {
				const created = doc.createNode(op.value) as ParsedNode;
				const idx = resolveSeqInsertIndex(parent, op.position, op.referencePath);
				parent.items.splice(idx, 0, created);
				return null;
			}
			if (isMap(parent)) {
				if (op.key === undefined) throw new Error("Object insert requires a key");
				assertSafeYamlTreeKey(op.key);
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
			assertValidYamlPath(doc, dataPathSegments(op.path));
			const last = pathLast(op.path);
			const parentPath = pathParent(op.path);
			if (!last || !parentPath) throw new Error("Cannot delete root");
			const parentSegs = dataPathSegments(parentPath);
			const parent = parentSegs.length === 0 ? (doc.contents) : (doc.getIn(parentSegs, true) as Node | null);
			if (isSeq(parent) && last.type === "index") {
				assertValidSequenceIndex(parent, last.index);
				const removed = parent.items[last.index];
				refuseAliasedAnchorRemoval(doc, removed as Node | null | undefined, diagnostics);
				parent.items.splice(last.index, 1);
				return null;
			}
			if (isMap(parent) && last.type === "key") {
				const idx = parent.items.findIndex((p) => stringifyPairKey(p) === last.key);
				if (idx < 0) throw new Error(`Key "${last.key}" not found`);
				const removed = parent.items[idx];
				refuseAliasedAnchorRemoval(doc, removed, diagnostics);
				parent.items.splice(idx, 1);
				return null;
			}
			throw new Error("Path/parent type mismatch");
		}
		case "duplicate-node": {
			assertValidYamlPath(doc, dataPathSegments(op.path));
			const last = pathLast(op.path);
			const parentPath = pathParent(op.path);
			if (!last || !parentPath) throw new Error("Cannot duplicate root");
			const parentSegs = dataPathSegments(parentPath);
			const parent = parentSegs.length === 0 ? (doc.contents) : (doc.getIn(parentSegs, true) as Node | null);
			const segs = dataPathSegments(op.path);
			const target = doc.getIn(segs, true) as Node | null;
			refuseAnchoredCollectionDuplication(target, diagnostics);
			const targetJs = (doc.getIn(segs)) ?? null;
			if (isSeq(parent) && last.type === "index") {
				assertValidSequenceIndex(parent, last.index);
				const cloned = doc.createNode(targetJs) as ParsedNode;
				parent.items.splice(last.index + 1, 0, cloned);
				if (target) {
					return { level: "warn", reason: "The copy may lose comments or anchors." };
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
				return { level: "warn", reason: "The copy may lose comments or anchors." };
			}
			throw new Error("Path/parent type mismatch");
		}
		case "move-node": {
			assertValidYamlPath(doc, dataPathSegments(op.path));
			const last = pathLast(op.path);
			const parentPath = pathParent(op.path);
			if (!last || !parentPath) throw new Error("Cannot move root");
			const parentSegs = dataPathSegments(parentPath);
			const parent = parentSegs.length === 0 ? (doc.contents) : (doc.getIn(parentSegs, true) as Node | null);
			if (isSeq(parent) && last.type === "index") {
				assertValidSequenceIndex(parent, last.index);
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
			assertValidYamlPath(doc, segs);
			const node = (segs.length === 0 ? doc.contents : (doc.getIn(segs, true) as Node | null));
			if (isAlias(node)) throw new Error("Cannot convert a YAML alias; resolve it in source mode");
			// Determine the current semantic type for the identity guard.
			let currentType: "string" | "number" | "boolean" | "null" | "object" | "array";
			let currentValue: unknown = null;
			let containerSize = 0;
			if (!node) {
				currentType = "null";
			} else if (isScalar(node)) {
				currentValue = node.value;
				const vt = classifyValue(node.value);
				currentType = vt === "object" || vt === "array" ? "string" : vt;
			} else if (isMap(node)) {
				currentType = "object";
				containerSize = node.items.length;
				currentValue = {};
			} else if (isSeq(node)) {
				currentType = "array";
				containerSize = node.items.length;
				currentValue = [];
			} else {
				currentType = "null";
			}
			// Convert-to-current-type is an identity operation (no reset).
			if (currentType === op.nextType) return null;
			// Shared preserving rules: 42 <-> "42", "42" -> 42, true <-> "true".
			// Non-numeric strings to number/boolean throw (explicit refusal).
			const converted = convertScalarPreserving(currentValue, op.nextType);
			const isContainer = currentType === "object" || currentType === "array";
			// Empty containers carry no content: converting {} -> 0 is not lossy.
			const lossReason = isContainer
				? containerSize > 0
					? "This conversion removes all child values."
					: null
				: converted.lossy
					? "This conversion loses part or all of the original value."
					: null;
			const applyScalarInPlace = (target: Scalar): LossyInfo | null => {
				if (hasIncompatibleScalarTag(target, converted.value)) {
					refuseAliasedAnchorRemoval(doc, target, diagnostics);
					if (segs.length === 0) doc.contents = doc.createNode(converted.value);
					else doc.setIn(segs, doc.createNode(converted.value));
					return { level: "warn", reason: "This conversion removes an incompatible YAML tag." };
				}
				setYamlScalarValue(target, converted.value);
				return lossReason ? { level: "warn", reason: lossReason } : null;
			};
			if (segs.length === 0) {
				if (
					isScalar(doc.contents) &&
					(op.nextType === "string" || op.nextType === "number" || op.nextType === "boolean" || op.nextType === "null")
				) {
					return applyScalarInPlace(doc.contents);
				}
				const wasEmpty = doc.contents === null;
				refuseAliasedAnchorRemoval(doc, doc.contents, diagnostics);
				doc.contents = doc.createNode(converted.value);
				if (wasEmpty) return null;
				return { level: "warn", reason: lossReason ?? "Replacing the root may remove comments or styling." };
			}
			if (
				isScalar(node) &&
				(op.nextType === "string" || op.nextType === "number" || op.nextType === "boolean" || op.nextType === "null")
			) {
				return applyScalarInPlace(node);
			}
			refuseAliasedAnchorRemoval(doc, node, diagnostics);
			doc.setIn(segs, doc.createNode(converted.value));
			return { level: "warn", reason: lossReason ?? "Replacing this value may remove comments or styling." };
		}
	}
}

function setYamlScalarValue(node: Scalar, value: unknown): void {
	const previousKind = node.value === null ? "null" : typeof node.value;
	const nextKind = value === null ? "null" : typeof value;
	node.value = value;
	node.source = undefined;
	if (previousKind !== nextKind) {
		node.type = Scalar.PLAIN;
		node.format = undefined;
	}
}

function assertNoYamlMergeKeys(value: unknown, seen: WeakSet<object> = new WeakSet()): void {
	if (value === null || typeof value !== "object") return;
	if (seen.has(value)) return;
	seen.add(value);
	if (Array.isArray(value)) {
		for (const item of value) assertNoYamlMergeKeys(item, seen);
		return;
	}
	for (const key of Object.keys(value)) {
		if (key === "<<") {
			throw new Error('Cannot create the reserved YAML merge key "<<" in tree mode; use source mode');
		}
		assertNoYamlMergeKeys((value as Record<string, unknown>)[key], seen);
	}
}

function assertSafeYamlTreeKey(key: string): void {
	if (key === "<<") {
		throw new Error('Cannot create the reserved YAML merge key "<<" in tree mode; use source mode');
	}
}

function refuseAnchoredCollectionDuplication(
	target: Node | null,
	diagnostics: NodeDiagnostic[],
): void {
	if ((!isMap(target) && !isSeq(target)) || !nodeContainsAnchor(target)) return;
	const message = "Cannot duplicate a YAML collection containing an anchor; use source mode";
	diagnostics.push(createDiagnostic({
		severity: "warning",
		source: "operation",
		message,
	}));
	throw new YamlOperationRefusal(message, {
		level: "error",
		reason: "Duplicating the collection would create duplicate anchors and could retarget aliases",
	});
}

function nodeContainsAnchor(node: Node | null | undefined): boolean {
	if (!node) return false;
	if ((isScalar(node) || isMap(node) || isSeq(node)) && Boolean(node.anchor)) return true;
	if (isMap(node)) {
		return node.items.some((pair) =>
			nodeContainsAnchor(pair.key as Node | null | undefined)
			|| nodeContainsAnchor(pair.value as Node | null | undefined));
	}
	if (isSeq(node)) {
		return node.items.some((item) => nodeContainsAnchor(item as Node | null | undefined));
	}
	return false;
}

function assertYamlOperationPaths(op: DataOperation): void {
	const paths = op.type === "insert-child"
		? [op.parentPath, ...(op.referencePath ? [op.referencePath] : [])]
		: [op.path];
	for (const path of paths) {
		if (path.format !== "yaml") throw new Error("YAML operations require YAML paths");
		if (path.segments.some((segment) => segment.type === "document")) {
			throw new Error("YAML operations do not accept document path segments");
		}
	}
}

function hasIncompatibleScalarTag(node: Scalar, value: unknown): boolean {
	if (!node.tag) return false;
	switch (node.tag) {
		case "!!str":
		case "tag:yaml.org,2002:str":
			return typeof value !== "string";
		case "!!int":
		case "tag:yaml.org,2002:int":
			return typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value);
		case "!!float":
		case "tag:yaml.org,2002:float":
			return typeof value !== "number";
		case "!!bool":
		case "tag:yaml.org,2002:bool":
			return typeof value !== "boolean";
		case "!!null":
		case "tag:yaml.org,2002:null":
			return value !== null;
		case "!!timestamp":
		case "tag:yaml.org,2002:timestamp":
			return !(value instanceof Date);
		default:
			return classifyValue(node.value) !== classifyValue(value);
	}
}

function assertValidSequenceIndex(seq: YAMLSeq, index: number): void {
	if (!Number.isInteger(index) || index < 0 || index >= seq.items.length) {
		throw new Error(`Sequence index ${index} is out of range`);
	}
}

function assertValidYamlPath(doc: Document, segs: (string | number)[]): void {
	let current = doc.contents;
	for (const segment of segs) {
		if (typeof segment === "number") {
			if (!isSeq(current)) throw new Error("Path/parent type mismatch");
			assertValidSequenceIndex(current, segment);
			current = current.items[segment] as Node | null;
			continue;
		}
		if (!isMap(current)) throw new Error("Path/parent type mismatch");
		const pair = current.items.find((item) => stringifyPairKey(item) === segment);
		if (!pair) throw new Error(`Key "${segment}" not found`);
		current = pair.value as Node | null;
	}
}

function refuseAliasedAnchorRemoval(
	doc: Document,
	removed: Pair | Node | null | undefined,
	diagnostics: NodeDiagnostic[],
): void {
	if (!removed || !hasAliasReferences(doc, removed)) return;
	diagnostics.push(
		createDiagnostic({
			severity: "warning",
			source: "operation",
			message: "Cannot remove an anchor that is referenced by an alias",
		}),
	);
	throw new YamlOperationRefusal(
		"Cannot remove an anchor that is referenced by an alias",
		{ level: "error", reason: "Removing this anchor would leave an unresolved alias" },
	);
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
	const anchors = new Set<string>();
	const removedNodes = new Set<Node>();
	const collectRemoved = (item: Pair | Node | null | undefined): void => {
		if (!item) return;
		if (isPair(item)) {
			collectRemoved(item.key as Node | null | undefined);
			collectRemoved(item.value as Node | null | undefined);
			return;
		}
		removedNodes.add(item);
		if ((isScalar(item) || isMap(item) || isSeq(item)) && item.anchor) anchors.add(item.anchor);
		if (isMap(item)) for (const pair of item.items) collectRemoved(pair);
		if (isSeq(item)) for (const child of item.items) collectRemoved(child as Node | null | undefined);
	};
	collectRemoved(removed);
	if (anchors.size === 0) return false;

	let found = false;
	const visit = (item: Pair | Node | null | undefined): void => {
		if (!item || found) return;
		if (isPair(item)) {
			visit(item.key as Node | null | undefined);
			visit(item.value as Node | null | undefined);
			return;
		}
		if (removedNodes.has(item)) return;
		if (isAlias(item) && anchors.has(item.source)) {
			found = true;
			return;
		}
		if (isMap(item)) for (const pair of item.items) visit(pair);
		if (isSeq(item)) for (const child of item.items) visit(child as Node | null | undefined);
	};
	visit(doc.contents);
	return found;
}

export function addYamlDocument(document: ParsedDocument): ParsedDocument {
	if (document.treeSupported === false) return document;
	const state = getState(document);
	const newDoc = new Document({});
	if (newDoc.directives) newDoc.directives.docStart = true;
	const documents = [...state.documents, newDoc];
	return makeParsedDocument({ documents, activeIndex: documents.length - 1, version: state.version + 1 });
}

export function removeYamlDocument(document: ParsedDocument, index: number): ParsedDocument {
	if (document.treeSupported === false) return document;
	const state = getState(document);
	if (state.documents.length <= 1 || index < 0 || index >= state.documents.length) return document;
	const documents = state.documents.filter((_, i) => i !== index);
	const activeIndex = index < state.activeIndex
		? state.activeIndex - 1
		: Math.min(state.activeIndex, documents.length - 1);
	return makeParsedDocument({ documents, activeIndex, version: state.version + 1 });
}
