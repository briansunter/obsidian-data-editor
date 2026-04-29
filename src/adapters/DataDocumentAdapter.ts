import type { DataFormat } from "../view/viewTypes";
import type { DataPath } from "../model/path";
import type { TreeNode } from "../model/tree";
import type { DataOperation } from "../model/operations";
import type { NodeDiagnostic } from "../model/diagnostics";

export interface ParsedDocument {
	format: DataFormat;
	value: unknown;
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
	lossiness?: { level: "warn" | "error"; reason: string };
}

export interface DataDocumentAdapter {
	format: DataFormat;
	parse(source: string): ParseResult;
	serialize(document: ParsedDocument, options: SerializeOptions): SerializeResult;
	buildTree(document: ParsedDocument, expanded: Set<string>): TreeNode[];
	getValue(document: ParsedDocument, path: DataPath): unknown;
	applyOperation(document: ParsedDocument, operation: DataOperation): OperationResult;
}
