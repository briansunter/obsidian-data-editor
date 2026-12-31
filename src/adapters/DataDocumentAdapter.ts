import type { DataFormat } from "../view/viewTypes";
import type { DataPath } from "../model/path";
import type { TreeExpansion, TreeNode } from "../model/tree";
import type { DataOperation } from "../model/operations";
import type { NodeDiagnostic } from "../model/diagnostics";

export interface ParsedDocument {
	format: DataFormat;
	value: unknown;
	/** False when a valid format construct cannot be represented by DataPath. */
	treeSupported?: boolean;
	raw?: unknown;
	documentCount?: number;
	activeDocumentIndex?: number;
}

export interface ParseResult {
	ok: boolean;
	document: ParsedDocument | null;
	diagnostics: NodeDiagnostic[];
}

export interface SerializeOptions {
	jsonIndent: number | "tab";
	jsonTrailingNewline: boolean;
	jsonSortKeysOnFormat?: boolean;
}

export interface SerializeResult {
	text: string;
	lossiness?: { level: "warn" | "error"; reason: string };
}

export interface OperationResult {
	ok: boolean;
	document: ParsedDocument;
	diagnostics: NodeDiagnostic[];
	reason?: string;
	/** Original spelling when the decoded value cannot represent the source precisely. */
	previousLiteral?: string;
	lossiness?: { level: "warn" | "error"; reason: string };
}

export interface DataDocumentAdapter {
	format: DataFormat;
	parse(source: string): ParseResult;
	/** Select one logical Document from a parsed file without mutating the input. */
	selectDocument(document: ParsedDocument, index: number): ParsedDocument;
	serialize(document: ParsedDocument, options: SerializeOptions): SerializeResult;
	buildTree(document: ParsedDocument, expanded: TreeExpansion, maxRows?: number): TreeNode[];
	getValue(document: ParsedDocument, path: DataPath): unknown;
	/**
	 * Return an updated Document while leaving the input unchanged. This makes a
	 * refused or cancelled lossy Operation safe to discard without reparsing.
	 */
	applyOperation(document: ParsedDocument, operation: DataOperation): OperationResult;
}
