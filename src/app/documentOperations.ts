import type {
	DataDocumentAdapter,
	ParsedDocument,
	SerializeOptions,
} from "../adapters/DataDocumentAdapter";
import { createDiagnostic, type NodeDiagnostic } from "../model/diagnostics";
import type { DataOperation } from "../model/operations";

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

export type PreparedDocumentOperation =
	| {
			ok: true;
			text: string;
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
	return prepareDocumentSerialization({
		adapter,
		document: applied.document,
		serializeOptions,
		diagnostics: applied.diagnostics,
		lossiness: applied.lossiness,
	});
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
