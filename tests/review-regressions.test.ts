import { describe, expect, test } from "bun:test";
import { jsonAdapter } from "../src/adapters/jsonAdapter";
import { yamlAdapter } from "../src/adapters/yamlAdapter";
import { findSearchMatches } from "../src/app/treeState";
import { buildTreeRows } from "../src/model/tree";
import { pathToJsonPointer } from "../src/model/path";
import { convertScalarPreserving } from "../src/model/operations";
import type { SerializeOptions } from "../src/adapters/DataDocumentAdapter";

const opts: SerializeOptions = { jsonIndent: 2, jsonTrailingNewline: false };

function jroot() {
	return { format: "json" as const, segments: [] };
}
function yroot() {
	return { format: "yaml" as const, segments: [] };
}
function ykey(key: string) {
	return { format: "yaml" as const, segments: [{ type: "key" as const, key }] };
}

describe("P1: JSON numeric fidelity", () => {
	function editOther(src: string): string {
		const parsed = jsonAdapter.parse(src);
		expect(parsed.ok).toBe(true);
		expect(parsed.document?.treeSupported ?? true).not.toBe(false);
		const op = jsonAdapter.applyOperation(parsed.document!, {
			type: "set-value",
			path: { format: "json", segments: [{ type: "key", key: "other" }] },
			value: 1,
		});
		expect(op.ok).toBe(true);
		return jsonAdapter.serialize(op.document, opts).text;
	}

	test("unsafe integer stays tree-editable and an unrelated edit keeps its literal", () => {
		expect(editOther('{"value":9007199254740993,"other":0}')).toBe('{"value":9007199254740993,"other":1}');
	});

	test("underflowing exponent keeps its literal", () => {
		expect(editOther('{"v":1e-400,"other":0}')).toBe('{"v":1e-400,"other":1}');
	});

	test("high-precision decimal keeps its literal", () => {
		expect(editOther('{"v":0.123456789012345678901,"other":0}')).toBe(
			'{"v":0.123456789012345678901,"other":1}',
		);
	});

	test("re-committing the rounded value of an unsafe literal leaves it unchanged", () => {
		const parsed = jsonAdapter.parse('{"value":9007199254740993}');
		const op = jsonAdapter.applyOperation(parsed.document!, {
			type: "set-value",
			path: { format: "json", segments: [{ type: "key", key: "value" }] },
			value: 9007199254740992,
		});
		expect(op.ok).toBe(true);
		expect(jsonAdapter.serialize(op.document, opts).text).toBe('{"value":9007199254740993}');
	});

	test("ordinary numbers stay tree-editable", () => {
		const parsed = jsonAdapter.parse('{"v":42,"other":0}');
		expect(parsed.document?.treeSupported ?? true).not.toBe(false);
	});
});

describe("P1: JSON duplicate members", () => {
	test("duplicates are source-only and preserved (refused tree edit)", () => {
		const src = '{"name":"first","name":"second","other":0}';
		const parsed = jsonAdapter.parse(src);
		expect(parsed.document?.treeSupported).toBe(false);
		expect(parsed.diagnostics.some((d) => d.message.includes("duplicate"))).toBe(true);
		const op = jsonAdapter.applyOperation(parsed.document!, {
			type: "set-value",
			path: { format: "json", segments: [{ type: "key", key: "other" }] },
			value: 1,
		});
		expect(op.ok).toBe(false);
	});

	test("escaped duplicates decode to the same key", () => {
		const src = '{"\\u0041":1,"A":2}';
		const parsed = jsonAdapter.parse(src);
		expect(parsed.document?.treeSupported).toBe(false);
	});
});

describe("P1: shared convert-type contract", () => {
	test("42 -> number is identity; 42 -> string is '42'", () => {
		expect(convertScalarPreserving(42, "number")).toEqual({ value: 42, lossy: false });
		expect(convertScalarPreserving(42, "string")).toEqual({ value: "42", lossy: false });
		expect(convertScalarPreserving("42", "number")).toEqual({ value: 42, lossy: false });
	});

	test("non-numeric string to number throws (explicit refusal)", () => {
		expect(() => convertScalarPreserving("hello", "number")).toThrow();
	});

	test("YAML same-type conversion is identity", () => {
		const parsed = yamlAdapter.parse("value: 42\n");
		expect(parsed.document).not.toBeNull();
		const r = yamlAdapter.applyOperation(parsed.document!, {
			type: "convert-node",
			path: ykey("value"),
			nextType: "number",
		});
		expect(r.ok).toBe(true);
		expect(r.document.value).toEqual({ value: 42 });
		expect(r.lossiness).toBeUndefined();
	});

	test("YAML number -> string preserves content", () => {
		const parsed = yamlAdapter.parse("value: 42\n");
		const r = yamlAdapter.applyOperation(parsed.document!, {
			type: "convert-node",
			path: ykey("value"),
			nextType: "string",
		});
		expect(r.ok).toBe(true);
		expect(r.document.value).toEqual({ value: "42" });
	});

	test("JSON root same-type is a no-op", () => {
		const parsed = jsonAdapter.parse("42");
		const r = jsonAdapter.applyOperation(parsed.document!, {
			type: "convert-node",
			path: jroot(),
			nextType: "number",
		});
		expect(r.ok).toBe(true);
		expect(r.document.value).toBe(42);
		const text = jsonAdapter.serialize(r.document, opts).text;
		expect(text).toBe("42");
	});

	test("YAML root numeric string -> number preserves", () => {
		const parsed = yamlAdapter.parse('"42"\n');
		const r = yamlAdapter.applyOperation(parsed.document!, {
			type: "convert-node",
			path: yroot(),
			nextType: "number",
		});
		expect(r.ok).toBe(true);
		expect(r.document.value).toBe(42);
	});
});

describe("P2: search covers full values", () => {
	test("needle past the 60-char preview is still found", () => {
		const value = { value: "x".repeat(61) + "needle" };
		const rows = buildTreeRows(value, "json", new Set(["$", "$/k:value"]));
		const result = findSearchMatches(rows, "needle");
		expect(result.orderedIds.length).toBeGreaterThan(0);
		expect(result.valueIds.size).toBeGreaterThan(0);
	});
});

describe("P2: paths and empty keys", () => {
	test("root pointer is empty string, not slash", () => {
		expect(pathToJsonPointer({ format: "json", segments: [] })).toBe("");
	});

	test("empty-string member key is insertable and round-trips", () => {
		const parsed = jsonAdapter.parse("{}");
		const r = jsonAdapter.applyOperation(parsed.document!, {
			type: "insert-child",
			parentPath: jroot(),
			position: "child-end",
			key: "",
			value: 42,
		});
		expect(r.ok).toBe(true);
		const text = jsonAdapter.serialize(r.document, opts).text;
		expect(JSON.parse(text)).toEqual({ "": 42 });
	});
});
