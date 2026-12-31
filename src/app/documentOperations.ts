import type {
	DataDocumentAdapter,
	ParseResult,
	ParsedDocument,
	SerializeOptions,
} from "../adapters/DataDocumentAdapter";
import { createDiagnostic, type NodeDiagnostic } from "../model/diagnostics";
import type { DataOperation } from "../model/operations";
import { classifyValue, valuePreview } from "../model/tree";

/**
 * Share the exact same immutable parse between the synchronous auto-save
 * check and the following render. Retain only one revision per open editor.
 */
export function createSourceParser(adapter: DataDocumentAdapter) {
	let last: { text: string; result: ParseResult } | undefined;
	return (text: string) => {
		if (last?.text !== text) last = { text, result: adapter.parse(text) };
		return last.result;
	};
}

interface PrepareDocumentOperationOptions {
	adapter: DataDocumentAdapter;
	document: ParsedDocument;
	operation: DataOperation;
	serializeOptions: SerializeOptions;
}

interface PrepareDocumentSerializationOptions {
	adapter: DataDocumentAdapter;
	document: ParsedDocument;
	serializeOptions: SerializeOptions;
	diagnostics?: NodeDiagnostic[];
	lossiness?: { level: "warn" | "error"; reason: string };
}

export interface EditPreview {
	before: string;
	after: string;
}

// Keep previews bounded, including for nested collections and cyclic YAML aliases.
function describeValue(value: unknown): string {
	if (Array.isArray(value)) return value.length === 0 ? "[]" : `Array · ${value.length} item${value.length === 1 ? "" : "s"}`;
	if (value !== null && typeof value === "object") {
		const count = Object.keys(value).length;
		return count === 0 ? "{}" : `Object · ${count} ${count === 1 ? "property" : "properties"}`;
	}
	return Object.is(value, -0) ? "-0" : valuePreview(value, classifyValue(value));
}

export type PreparedDocumentOperation =
	| {
			ok: true;
			text: string;
			preview?: EditPreview;
			diagnostics: NodeDiagnostic[];
			lossiness?: { level: "warn" | "error"; reason: string };
	  }
	| {
			ok: false;
			reason: string;
			diagnostics: NodeDiagnostic[];
	  };

export function prepareDocumentOperation({
	adapter,
	document,
	operation,
	serializeOptions,
}: PrepareDocumentOperationOptions): PreparedDocumentOperation {
	let applied;
	try {
		applied = adapter.applyOperation(document, operation);
	} catch (error) {
		return operationFailure(error, []);
	}
	if (!applied.ok) {
		return {
			ok: false,
			reason: applied.reason ?? "Operation failed",
			diagnostics: applied.diagnostics,
		};
	}
	const prepared = prepareDocumentSerialization({
		adapter,
		document: applied.document,
		serializeOptions,
		diagnostics: applied.diagnostics,
		lossiness: applied.lossiness,
	});
	if (prepared.ok && prepared.lossiness && (operation.type === "convert-node" || operation.type === "set-value")) {
		try {
			prepared.preview = {
				before: applied.previousLiteral ?? describeValue(adapter.getValue(document, operation.path)),
				after: describeValue(adapter.getValue(applied.document, operation.path)),
			};
		} catch (error) {
			return operationFailure(error, applied.diagnostics);
		}
	}
	return prepared;
}

export function prepareDocumentSerialization({
	adapter,
	document,
	serializeOptions,
	diagnostics = [],
	lossiness,
}: PrepareDocumentSerializationOptions): PreparedDocumentOperation {
	try {
		const serialized = adapter.serialize(document, serializeOptions);
		const { text } = serialized;
		const reparsed = adapter.parse(text);
		if (!reparsed.ok) {
			const detail = reparsed.diagnostics[0]?.message ?? "unknown parse failure";
			return {
				ok: false,
				reason: `Operation produced invalid serialized source: ${detail}`,
				diagnostics: [...diagnostics, ...reparsed.diagnostics],
			};
		}
		return {
			ok: true,
			text,
			diagnostics,
			lossiness: lossiness ?? serialized.lossiness,
		};
	} catch (error) {
		return operationFailure(error, diagnostics);
	}
}

function operationFailure(error: unknown, diagnostics: NodeDiagnostic[]): PreparedDocumentOperation {
	const message = error instanceof Error ? error.message : String(error);
	return {
		ok: false,
		reason: message,
		diagnostics: [
			...diagnostics,
			createDiagnostic({ severity: "error", source: "operation", message }),
		],
	};
}
