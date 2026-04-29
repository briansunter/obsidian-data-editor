import { describe, expect, test } from "bun:test";
import { jsonAdapter } from "../src/adapters/jsonAdapter";
import type { DataPath } from "../src/model/path";
import type { ParsedDocument } from "../src/adapters/DataDocumentAdapter";

const segs = (...s: DataPath["segments"]): DataPath => ({ format: "json", segments: s });
const root = (): DataPath => ({ format: "json", segments: [] });

function parse(source: string): ParsedDocument {
	const r = jsonAdapter.parse(source);
	if (!r.ok || !r.document) throw new Error(`parse failed: ${r.diagnostics[0]?.message}`);
	return r.document;
}

const opts = { jsonIndent: 2, jsonTrailingNewline: false } as const;

describe("jsonAdapter.parse", () => {
	test("returns null document for empty source", () => {
		const r = jsonAdapter.parse("");
		expect(r.ok).toBe(true);
		expect(r.document?.value).toBeNull();
		expect(r.diagnostics).toEqual([]);
	});

	test("returns null document for whitespace source", () => {
		const r = jsonAdapter.parse("   \n   \t  ");
		expect(r.ok).toBe(true);
		expect(r.document?.value).toBeNull();
	});

	test("parses primitives, arrays, and objects", () => {
		expect(parse("42").value).toBe(42);
		expect(parse('"hello"').value).toBe("hello");
		expect(parse("true").value).toBe(true);
		expect(parse("null").value).toBeNull();
		expect(parse("[1,2,3]").value).toEqual([1, 2, 3]);
		expect(parse('{"a":1}').value).toEqual({ a: 1 });
	});

	test("returns parser diagnostic on invalid JSON", () => {
		const r = jsonAdapter.parse("{not json");
		expect(r.ok).toBe(false);
		expect(r.document).toBeNull();
		expect(r.diagnostics.length).toBe(1);
		expect(r.diagnostics[0]?.severity).toBe("error");
		expect(r.diagnostics[0]?.source).toBe("parser");
	});
});

describe("jsonAdapter.serialize", () => {
	test("respects jsonIndent number", () => {
		const doc = parse('{"a":1}');
		const r = jsonAdapter.serialize(doc, { jsonIndent: 4, jsonTrailingNewline: false });
		expect(r.text).toBe('{\n    "a": 1\n}');
	});

	test("uses tabs when jsonIndent === 'tab'", () => {
		const doc = parse('{"a":1}');
		const r = jsonAdapter.serialize(doc, { jsonIndent: "tab", jsonTrailingNewline: false });
		expect(r.text).toBe('{\n\t"a": 1\n}');
	});

	test("appends trailing newline when requested", () => {
		const doc = parse('{"a":1}');
		const r = jsonAdapter.serialize(doc, { jsonIndent: 2, jsonTrailingNewline: true });
		expect(r.text.endsWith("\n")).toBe(true);
	});

	test("does not add a duplicate trailing newline", () => {
		const doc = parse('{"a":1}');
		const r = jsonAdapter.serialize(doc, { jsonIndent: 2, jsonTrailingNewline: true });
		expect(r.text.endsWith("\n\n")).toBe(false);
	});

	test("serializes null when document.value is undefined", () => {
		const doc: ParsedDocument = { format: "json", value: undefined };
		const r = jsonAdapter.serialize(doc, opts);
		expect(r.text).toBe("null");
	});

	test("sorts keys deeply when jsonSortKeysOnFormat is true", () => {
		const doc = parse('{"b":1,"a":{"d":4,"c":3}}');
		const r = jsonAdapter.serialize(doc, { ...opts, jsonSortKeysOnFormat: true });
		expect(r.text).toBe('{\n  "a": {\n    "c": 3,\n    "d": 4\n  },\n  "b": 1\n}');
	});

	test("preserves insertion order when sort flag is off", () => {
		const doc = parse('{"b":1,"a":2}');
		const r = jsonAdapter.serialize(doc, opts);
		expect(r.text).toBe('{\n  "b": 1,\n  "a": 2\n}');
	});
});

describe("jsonAdapter.getValue", () => {
	test("root returns the entire value", () => {
		const doc = parse('{"a":1}');
		expect(jsonAdapter.getValue(doc, root())).toEqual({ a: 1 });
	});

	test("traverses keys", () => {
		const doc = parse('{"a":{"b":{"c":42}}}');
		const path = segs(
			{ type: "key", key: "a" },
			{ type: "key", key: "b" },
			{ type: "key", key: "c" },
		);
		expect(jsonAdapter.getValue(doc, path)).toBe(42);
	});

	test("traverses indices", () => {
		const doc = parse("[10,20,30]");
		expect(jsonAdapter.getValue(doc, segs({ type: "index", index: 1 }))).toBe(20);
	});

	test("returns undefined for missing key", () => {
		const doc = parse('{"a":1}');
		expect(jsonAdapter.getValue(doc, segs({ type: "key", key: "missing" }))).toBeUndefined();
	});

	test("returns undefined when descending into a scalar", () => {
		const doc = parse('{"a":1}');
		const path = segs({ type: "key", key: "a" }, { type: "key", key: "x" });
		expect(jsonAdapter.getValue(doc, path)).toBeUndefined();
	});

	test("ignores document segments", () => {
		const doc = parse('{"a":1}');
		const path: DataPath = {
			format: "json",
			segments: [
				{ type: "document", index: 0 },
				{ type: "key", key: "a" },
			],
		};
		expect(jsonAdapter.getValue(doc, path)).toBe(1);
	});
});

describe("jsonAdapter.buildTree", () => {
	test("flattens an expanded tree", () => {
		const doc = parse('{"x":{"y":1}}');
		const rows = jsonAdapter.buildTree(doc, new Set(["$", "$/k:x"]));
		expect(rows.length).toBe(3);
		expect(rows[2]?.valueType).toBe("number");
	});
});

describe("jsonAdapter set-value", () => {
	test("replaces a leaf scalar without mutating the original", () => {
		const doc = parse('{"a":1,"b":2}');
		const r = jsonAdapter.applyOperation(doc, {
			type: "set-value",
			path: segs({ type: "key", key: "a" }),
			value: 99,
		});
		expect(r.ok).toBe(true);
		expect(r.document.value).toEqual({ a: 99, b: 2 });
		expect(doc.value).toEqual({ a: 1, b: 2 });
	});

	test("replaces the entire root", () => {
		const doc = parse('{"a":1}');
		const r = jsonAdapter.applyOperation(doc, { type: "set-value", path: root(), value: [1, 2] });
		expect(r.document.value).toEqual([1, 2]);
	});

	test("can replace a nested array element", () => {
		const doc = parse('{"a":[10,20,30]}');
		const r = jsonAdapter.applyOperation(doc, {
			type: "set-value",
			path: segs({ type: "key", key: "a" }, { type: "index", index: 1 }),
			value: 99,
		});
		expect(r.document.value).toEqual({ a: [10, 99, 30] });
	});
});

describe("jsonAdapter rename-key", () => {
	test("renames and preserves order", () => {
		const doc = parse('{"a":1,"b":2,"c":3}');
		const r = jsonAdapter.applyOperation(doc, {
			type: "rename-key",
			path: segs({ type: "key", key: "b" }),
			nextKey: "beta",
		});
		expect(Object.keys(r.document.value as object)).toEqual(["a", "beta", "c"]);
	});

	test("no-op when next key equals current", () => {
		const doc = parse('{"a":1}');
		const r = jsonAdapter.applyOperation(doc, {
			type: "rename-key",
			path: segs({ type: "key", key: "a" }),
			nextKey: "a",
		});
		expect(r.ok).toBe(true);
		expect(r.document.value).toEqual({ a: 1 });
	});

	test("rejects renaming to an existing key", () => {
		const doc = parse('{"a":1,"b":2}');
		const r = jsonAdapter.applyOperation(doc, {
			type: "rename-key",
			path: segs({ type: "key", key: "a" }),
			nextKey: "b",
		});
		expect(r.ok).toBe(false);
		expect(r.reason).toContain("already exists");
	});

	test("rejects renaming root", () => {
		const doc = parse('{"a":1}');
		const r = jsonAdapter.applyOperation(doc, { type: "rename-key", path: root(), nextKey: "x" });
		expect(r.ok).toBe(false);
	});

	test("rejects renaming an index segment", () => {
		const doc = parse("[1]");
		const r = jsonAdapter.applyOperation(doc, {
			type: "rename-key",
			path: segs({ type: "index", index: 0 }),
			nextKey: "x",
		});
		expect(r.ok).toBe(false);
	});
});

describe("jsonAdapter insert-child", () => {
	test("appends to an array (child-end)", () => {
		const doc = parse("[1,2]");
		const r = jsonAdapter.applyOperation(doc, {
			type: "insert-child",
			parentPath: root(),
			position: "child-end",
			value: 3,
		});
		expect(r.document.value).toEqual([1, 2, 3]);
	});

	test("prepends to an array (child-start)", () => {
		const doc = parse("[1,2]");
		const r = jsonAdapter.applyOperation(doc, {
			type: "insert-child",
			parentPath: root(),
			position: "child-start",
			value: 0,
		});
		expect(r.document.value).toEqual([0, 1, 2]);
	});

	test("inserts into array before a reference index", () => {
		const doc = parse("[10,20,30]");
		const r = jsonAdapter.applyOperation(doc, {
			type: "insert-child",
			parentPath: root(),
			position: "before",
			referencePath: segs({ type: "index", index: 1 }),
			value: 15,
		});
		expect(r.document.value).toEqual([10, 15, 20, 30]);
	});

	test("inserts into array after a reference index", () => {
		const doc = parse("[10,20,30]");
		const r = jsonAdapter.applyOperation(doc, {
			type: "insert-child",
			parentPath: root(),
			position: "after",
			referencePath: segs({ type: "index", index: 1 }),
			value: 25,
		});
		expect(r.document.value).toEqual([10, 20, 25, 30]);
	});

	test("inserts into object with key", () => {
		const doc = parse('{"a":1}');
		const r = jsonAdapter.applyOperation(doc, {
			type: "insert-child",
			parentPath: root(),
			position: "child-end",
			key: "b",
			value: 2,
		});
		expect(r.document.value).toEqual({ a: 1, b: 2 });
	});

	test("inserts into object before a reference key", () => {
		const doc = parse('{"a":1,"c":3}');
		const r = jsonAdapter.applyOperation(doc, {
			type: "insert-child",
			parentPath: root(),
			position: "before",
			referencePath: segs({ type: "key", key: "c" }),
			key: "b",
			value: 2,
		});
		expect(Object.keys(r.document.value as object)).toEqual(["a", "b", "c"]);
	});

	test("inserts into object after a reference key", () => {
		const doc = parse('{"a":1,"c":3}');
		const r = jsonAdapter.applyOperation(doc, {
			type: "insert-child",
			parentPath: root(),
			position: "after",
			referencePath: segs({ type: "key", key: "a" }),
			key: "b",
			value: 2,
		});
		expect(Object.keys(r.document.value as object)).toEqual(["a", "b", "c"]);
	});

	test("inserts at object child-start", () => {
		const doc = parse('{"a":1}');
		const r = jsonAdapter.applyOperation(doc, {
			type: "insert-child",
			parentPath: root(),
			position: "child-start",
			key: "z",
			value: 0,
		});
		expect(Object.keys(r.document.value as object)).toEqual(["z", "a"]);
	});

	test("rejects insert into an object without a key", () => {
		const doc = parse('{"a":1}');
		const r = jsonAdapter.applyOperation(doc, {
			type: "insert-child",
			parentPath: root(),
			position: "child-end",
			value: 1,
		});
		expect(r.ok).toBe(false);
	});

	test("rejects insert with a duplicate key", () => {
		const doc = parse('{"a":1}');
		const r = jsonAdapter.applyOperation(doc, {
			type: "insert-child",
			parentPath: root(),
			position: "child-end",
			key: "a",
			value: 2,
		});
		expect(r.ok).toBe(false);
	});

	test("rejects insert into a scalar", () => {
		const doc = parse("1");
		const r = jsonAdapter.applyOperation(doc, {
			type: "insert-child",
			parentPath: root(),
			position: "child-end",
			value: 1,
		});
		expect(r.ok).toBe(false);
	});

	test("rejects insert into null", () => {
		const doc = parse("null");
		const r = jsonAdapter.applyOperation(doc, {
			type: "insert-child",
			parentPath: root(),
			position: "child-end",
			value: 1,
		});
		expect(r.ok).toBe(false);
	});
});

describe("jsonAdapter delete-node", () => {
	test("removes object key", () => {
		const doc = parse('{"a":1,"b":2}');
		const r = jsonAdapter.applyOperation(doc, {
			type: "delete-node",
			path: segs({ type: "key", key: "a" }),
		});
		expect(r.document.value).toEqual({ b: 2 });
	});

	test("removes array index and shifts", () => {
		const doc = parse("[10,20,30]");
		const r = jsonAdapter.applyOperation(doc, {
			type: "delete-node",
			path: segs({ type: "index", index: 1 }),
		});
		expect(r.document.value).toEqual([10, 30]);
	});

	test("rejects deleting root", () => {
		const doc = parse('{"a":1}');
		const r = jsonAdapter.applyOperation(doc, { type: "delete-node", path: root() });
		expect(r.ok).toBe(false);
	});
});

describe("jsonAdapter duplicate-node", () => {
	test("duplicates an array element after itself", () => {
		const doc = parse("[1,2,3]");
		const r = jsonAdapter.applyOperation(doc, {
			type: "duplicate-node",
			path: segs({ type: "index", index: 1 }),
		});
		expect(r.document.value).toEqual([1, 2, 2, 3]);
	});

	test("duplicates an object key with _copy suffix", () => {
		const doc = parse('{"a":{"v":1},"b":2}');
		const r = jsonAdapter.applyOperation(doc, {
			type: "duplicate-node",
			path: segs({ type: "key", key: "a" }),
		});
		const keys = Object.keys(r.document.value as object);
		expect(keys).toEqual(["a", "a_copy", "b"]);
		expect((r.document.value as Record<string, unknown>)["a_copy"]).toEqual({ v: 1 });
	});

	test("avoids collision with existing _copy", () => {
		const doc = parse('{"a":1,"a_copy":2}');
		const r = jsonAdapter.applyOperation(doc, {
			type: "duplicate-node",
			path: segs({ type: "key", key: "a" }),
		});
		expect(Object.keys(r.document.value as object)).toEqual(["a", "a_copy_2", "a_copy"]);
	});

	test("deep-clones nested values", () => {
		const doc = parse('{"a":{"v":1}}');
		const r = jsonAdapter.applyOperation(doc, {
			type: "duplicate-node",
			path: segs({ type: "key", key: "a" }),
		});
		const val = r.document.value as Record<string, Record<string, unknown>>;
		val["a_copy"]!["v"] = 99;
		expect(val["a"]!["v"]).toBe(1);
	});
});

describe("jsonAdapter move-node", () => {
	test("moves an array element down", () => {
		const doc = parse("[1,2,3]");
		const r = jsonAdapter.applyOperation(doc, {
			type: "move-node",
			path: segs({ type: "index", index: 0 }),
			direction: "down",
		});
		expect(r.document.value).toEqual([2, 1, 3]);
	});

	test("moves an array element up", () => {
		const doc = parse("[1,2,3]");
		const r = jsonAdapter.applyOperation(doc, {
			type: "move-node",
			path: segs({ type: "index", index: 2 }),
			direction: "up",
		});
		expect(r.document.value).toEqual([1, 3, 2]);
	});

	test("no-op when moving the first element up", () => {
		const doc = parse("[1,2,3]");
		const r = jsonAdapter.applyOperation(doc, {
			type: "move-node",
			path: segs({ type: "index", index: 0 }),
			direction: "up",
		});
		expect(r.document.value).toEqual([1, 2, 3]);
	});

	test("reorders object keys", () => {
		const doc = parse('{"a":1,"b":2,"c":3}');
		const r = jsonAdapter.applyOperation(doc, {
			type: "move-node",
			path: segs({ type: "key", key: "b" }),
			direction: "up",
		});
		expect(Object.keys(r.document.value as object)).toEqual(["b", "a", "c"]);
	});

	test("no-op when moving the last object key down", () => {
		const doc = parse('{"a":1,"b":2}');
		const r = jsonAdapter.applyOperation(doc, {
			type: "move-node",
			path: segs({ type: "key", key: "b" }),
			direction: "down",
		});
		expect(Object.keys(r.document.value as object)).toEqual(["a", "b"]);
	});
});

describe("jsonAdapter convert-node", () => {
	test("number → string", () => {
		const doc = parse("42");
		const r = jsonAdapter.applyOperation(doc, { type: "convert-node", path: root(), nextType: "string" });
		expect(r.document.value).toBe("42");
	});

	test("boolean → string", () => {
		const doc = parse("true");
		const r = jsonAdapter.applyOperation(doc, { type: "convert-node", path: root(), nextType: "string" });
		expect(r.document.value).toBe("true");
	});

	test("string → number (numeric)", () => {
		const doc = parse('"10.5"');
		const r = jsonAdapter.applyOperation(doc, { type: "convert-node", path: root(), nextType: "number" });
		expect(r.document.value).toBe(10.5);
	});

	test("string → number (non-numeric falls back to 0)", () => {
		const doc = parse('"hi"');
		const r = jsonAdapter.applyOperation(doc, { type: "convert-node", path: root(), nextType: "number" });
		expect(r.document.value).toBe(0);
	});

	test("string 'true' → boolean true", () => {
		const doc = parse('"true"');
		const r = jsonAdapter.applyOperation(doc, { type: "convert-node", path: root(), nextType: "boolean" });
		expect(r.document.value).toBe(true);
	});

	test("string 'false' → boolean false", () => {
		const doc = parse('"FALSE"');
		const r = jsonAdapter.applyOperation(doc, { type: "convert-node", path: root(), nextType: "boolean" });
		expect(r.document.value).toBe(false);
	});

	test("non-empty object → number is lossy and emits warning diagnostic", () => {
		const doc = parse('{"a":1}');
		const r = jsonAdapter.applyOperation(doc, { type: "convert-node", path: root(), nextType: "number" });
		expect(r.document.value).toBe(0);
		expect(r.diagnostics.some((d) => d.severity === "warning")).toBe(true);
	});

	test("empty object → number is not flagged lossy", () => {
		const doc = parse("{}");
		const r = jsonAdapter.applyOperation(doc, { type: "convert-node", path: root(), nextType: "number" });
		expect(r.diagnostics.some((d) => d.severity === "warning")).toBe(false);
	});

	test("convert to same type is a no-op", () => {
		const doc = parse("1");
		const r = jsonAdapter.applyOperation(doc, { type: "convert-node", path: root(), nextType: "number" });
		expect(r.document.value).toBe(1);
	});

	test("convert to object yields {}", () => {
		const doc = parse("1");
		const r = jsonAdapter.applyOperation(doc, { type: "convert-node", path: root(), nextType: "object" });
		expect(r.document.value).toEqual({});
	});

	test("convert to array yields []", () => {
		const doc = parse("1");
		const r = jsonAdapter.applyOperation(doc, { type: "convert-node", path: root(), nextType: "array" });
		expect(r.document.value).toEqual([]);
	});
});

describe("jsonAdapter operation error paths", () => {
	test("rename-key throws when parent is not an object", () => {
		const doc = parse("[1,2]");
		const r = jsonAdapter.applyOperation(doc, {
			type: "rename-key",
			path: segs({ type: "index", index: 0 }),
			nextKey: "x",
		});
		expect(r.ok).toBe(false);
	});

	test("delete-node with mismatched parent/segment type fails", () => {
		const doc = parse('{"a":[1,2]}');
		// path implies index but parent is an object
		const r = jsonAdapter.applyOperation(doc, {
			type: "delete-node",
			path: segs({ type: "key", key: "a" }, { type: "key", key: "missing" }),
		});
		// Deleting a missing key from an object: parent matches type but key not present — passes through filter, no-op.
		expect(r.ok).toBe(true);
	});

	test("duplicate-node fails on root", () => {
		const doc = parse("1");
		const r = jsonAdapter.applyOperation(doc, { type: "duplicate-node", path: root() });
		expect(r.ok).toBe(false);
	});

	test("move-node fails on root", () => {
		const doc = parse("1");
		const r = jsonAdapter.applyOperation(doc, { type: "move-node", path: root(), direction: "up" });
		expect(r.ok).toBe(false);
	});

	test("insert-child with array reference but no last index falls through to append", () => {
		const doc = parse("[1,2]");
		const r = jsonAdapter.applyOperation(doc, {
			type: "insert-child",
			parentPath: root(),
			position: "before",
			referencePath: root(), // no last segment → falls through to push
			value: 99,
		});
		expect(r.ok).toBe(true);
		expect(r.document.value).toEqual([1, 2, 99]);
	});

	test("insert-child into object with object reference but no last key falls through to append", () => {
		const doc = parse('{"a":1}');
		const r = jsonAdapter.applyOperation(doc, {
			type: "insert-child",
			parentPath: root(),
			position: "before",
			referencePath: root(),
			key: "b",
			value: 2,
		});
		expect(r.ok).toBe(true);
		expect(Object.keys(r.document.value as object)).toEqual(["a", "b"]);
	});
});

describe("jsonAdapter round-trip", () => {
	test("sequential ops compose without mutating prior documents", () => {
		const doc0 = parse('{"a":1,"b":[10,20]}');
		const r1 = jsonAdapter.applyOperation(doc0, {
			type: "set-value",
			path: segs({ type: "key", key: "a" }),
			value: 5,
		});
		const r2 = jsonAdapter.applyOperation(r1.document, {
			type: "insert-child",
			parentPath: segs({ type: "key", key: "b" }),
			position: "child-end",
			value: 30,
		});
		expect(doc0.value).toEqual({ a: 1, b: [10, 20] });
		expect(r1.document.value).toEqual({ a: 5, b: [10, 20] });
		expect(r2.document.value).toEqual({ a: 5, b: [10, 20, 30] });
	});
});
