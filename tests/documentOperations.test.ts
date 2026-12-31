import { describe, expect, test } from "bun:test";
import type {
	DataDocumentAdapter,
	OperationResult,
	ParsedDocument,
} from "../src/adapters/DataDocumentAdapter";
import {
	createSourceParser,
	prepareDocumentOperation,
	prepareDocumentSerialization,
} from "../src/app/documentOperations";
import type { DataOperation } from "../src/model/operations";

const document: ParsedDocument = { format: "json", value: { answer: 1 } };
const operation: DataOperation = {
	type: "set-value",
	path: { format: "json", segments: [{ type: "key", key: "answer" }] },
	value: 2,
};

function adapterWith(overrides: Partial<DataDocumentAdapter>): DataDocumentAdapter {
	const successfulOperation: OperationResult = {
		ok: true,
		document: { format: "json", value: { answer: 2 } },
		diagnostics: [],
	};
	return {
		format: "json",
		parse: () => ({ ok: true, document, diagnostics: [] }),
		selectDocument: (parsed) => parsed,
		serialize: () => ({ text: '{"answer":2}' }),
		buildTree: () => [],
		getValue: () => undefined,
		applyOperation: () => successfulOperation,
		...overrides,
	};
}

describe("prepareDocumentOperation", () => {
	test("turns a thrown Adapter Operation into a failure without serializing", () => {
		let serializeCalls = 0;
		const adapter = adapterWith({
			applyOperation: () => { throw new Error("Adapter exploded"); },
			serialize: () => {
				serializeCalls += 1;
				return { text: "never" };
			},
		});

		const result = prepareDocumentOperation({
			adapter,
			document,
			operation,
			serializeOptions: { jsonIndent: 2, jsonTrailingNewline: true },
		});

		expect(result.ok).toBe(false);
		if (result.ok) throw new Error("Expected failure");
		expect(result.reason).toContain("Adapter exploded");
		expect(result.diagnostics[0]).toMatchObject({ source: "operation", severity: "error" });
		expect(serializeCalls).toBe(0);
	});

	test("preserves an Adapter refusal and does not serialize it", () => {
		let serializeCalls = 0;
		const diagnostic = {
			id: "refused",
			severity: "warning" as const,
			source: "operation" as const,
			message: "Refused safely",
		};
		const adapter = adapterWith({
			applyOperation: () => ({
				ok: false,
				document,
				diagnostics: [diagnostic],
				reason: "Refused safely",
			}),
			serialize: () => {
				serializeCalls += 1;
				return { text: "never" };
			},
		});

		const result = prepareDocumentOperation({
			adapter,
			document,
			operation,
			serializeOptions: { jsonIndent: 2, jsonTrailingNewline: true },
		});

		expect(result).toEqual({ ok: false, reason: "Refused safely", diagnostics: [diagnostic] });
		expect(serializeCalls).toBe(0);
	});

	test("turns serialization failures into an operation Diagnostic", () => {
		const adapter = adapterWith({
			serialize: () => {
				throw new Error("Unresolved alias");
			},
		});

		const result = prepareDocumentOperation({
			adapter,
			document,
			operation,
			serializeOptions: { jsonIndent: 2, jsonTrailingNewline: true },
		});

		expect(result.ok).toBe(false);
		if (result.ok) throw new Error("Expected failure");
		expect(result.reason).toContain("Unresolved alias");
		expect(result.diagnostics.at(-1)).toMatchObject({
			severity: "error",
			source: "operation",
		});
	});

	test("rejects serialized source that the Adapter cannot parse", () => {
		const adapter = adapterWith({
			serialize: () => ({ text: "invalid" }),
			parse: () => ({
				ok: false,
				document: null,
				diagnostics: [{
					id: "parse-1",
					severity: "error",
					source: "parser",
					message: "Invalid serialized source",
				}],
			}),
		});

		const result = prepareDocumentOperation({
			adapter,
			document,
			operation,
			serializeOptions: { jsonIndent: 2, jsonTrailingNewline: true },
		});

		expect(result.ok).toBe(false);
		if (result.ok) throw new Error("Expected failure");
		expect(result.reason).toContain("Invalid serialized source");
		expect(result.diagnostics.some((diagnostic) => diagnostic.source === "parser")).toBe(true);
	});

	test("preserves operation Diagnostics and Lossiness on valid output", () => {
		const warning = {
			id: "operation-1",
			severity: "warning" as const,
			source: "operation" as const,
			message: "Formatting changed",
		};
		const adapter = adapterWith({
			applyOperation: () => ({
				ok: true,
				document: { format: "json", value: { answer: 2 } },
				diagnostics: [warning],
				lossiness: { level: "warn", reason: "Formatting changed" },
			}),
		});

		const result = prepareDocumentOperation({
			adapter,
			document,
			operation,
			serializeOptions: { jsonIndent: 2, jsonTrailingNewline: true },
		});

		expect(result).toMatchObject({
			ok: true,
			text: '{"answer":2}',
			diagnostics: [warning],
			lossiness: { level: "warn", reason: "Formatting changed" },
		});
	});
});

describe("prepareDocumentSerialization", () => {
	test("turns format serialization failures into a Diagnostic", () => {
		const adapter = adapterWith({
			serialize: () => {
				throw new Error("Cannot format this document");
			},
		});

		const result = prepareDocumentSerialization({
			adapter,
			document,
			serializeOptions: { jsonIndent: 2, jsonTrailingNewline: true },
		});

		expect(result.ok).toBe(false);
		if (result.ok) throw new Error("Expected failure");
		expect(result.reason).toContain("Cannot format this document");
		expect(result.diagnostics.at(-1)).toMatchObject({ source: "operation", severity: "error" });
	});

	test("rejects formatted text that does not parse", () => {
		const adapter = adapterWith({
			serialize: () => ({ text: "not-json" }),
			parse: () => ({
				ok: false,
				document: null,
				diagnostics: [{
					id: "parse-format",
					severity: "error",
					source: "parser",
					message: "Formatted text is invalid",
				}],
			}),
		});

		const result = prepareDocumentSerialization({
			adapter,
			document,
			serializeOptions: { jsonIndent: 2, jsonTrailingNewline: true },
		});

		expect(result.ok).toBe(false);
		if (result.ok) throw new Error("Expected failure");
		expect(result.reason).toContain("Formatted text is invalid");
	});
});

test("source validation and rendering share a parse only for the exact current text", () => {
	const calls: string[] = [];
	const parse = createSourceParser(adapterWith({
		parse: (text) => {
			calls.push(text);
			return { ok: text !== "{", document: text !== "{" ? document : null, diagnostics: [] };
		},
	}));
	expect(parse("{}")).toBe(parse("{}"));
	expect(parse("{").ok).toBe(false);
	expect(parse("{").ok).toBe(false);
	expect(parse("{}").ok).toBe(true);
	expect(calls).toEqual(["{}", "{", "{}"]);
});
