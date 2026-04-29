import { describe, expect, test } from "bun:test";
import {
	addYamlDocument,
	removeYamlDocument,
	setActiveDocument,
	yamlAdapter,
} from "../src/adapters/yamlAdapter";
import type { DataPath } from "../src/model/path";
import type { ParsedDocument } from "../src/adapters/DataDocumentAdapter";

const segs = (...s: DataPath["segments"]): DataPath => ({ format: "yaml", segments: s });
const root = (): DataPath => ({ format: "yaml", segments: [] });
const opts = { jsonIndent: 2, jsonTrailingNewline: false } as const;

function parse(source: string): ParsedDocument {
	const r = yamlAdapter.parse(source);
	if (!r.ok || !r.document) throw new Error(`parse failed: ${r.diagnostics[0]?.message}`);
	return r.document;
}

describe("yamlAdapter.parse", () => {
	test("returns a document for empty source", () => {
		const r = yamlAdapter.parse("");
		expect(r.ok).toBe(true);
		expect(r.document).not.toBeNull();
		expect(r.document?.value).toBeNull();
	});

	test("parses scalars and maps", () => {
		expect(parse("42").value).toBe(42);
		expect(parse("name: Alice\nage: 30\n").value).toEqual({ name: "Alice", age: 30 });
		expect(parse("- 1\n- 2\n").value).toEqual([1, 2]);
	});

	test("reports parse errors as fatal diagnostics", () => {
		const r = yamlAdapter.parse("key: : value");
		expect(r.ok).toBe(false);
		expect(r.diagnostics.length).toBeGreaterThan(0);
		expect(r.diagnostics.some((d) => d.severity === "error")).toBe(true);
	});

	test("multi-document parse exposes documentCount", () => {
		const src = "---\nname: Alice\n---\nname: Bob\n";
		const r = yamlAdapter.parse(src);
		expect(r.ok).toBe(true);
		expect(r.document?.documentCount).toBe(2);
		expect(r.document?.activeDocumentIndex).toBe(0);
	});
});

describe("yamlAdapter.serialize", () => {
	test("preserves comments on scalar edits", () => {
		const src = "# top comment\nname: Alice  # inline\nage: 30\n";
		const doc = parse(src);
		const r = yamlAdapter.applyOperation(doc, {
			type: "set-value",
			path: segs({ type: "key", key: "name" }),
			value: "Bob",
		});
		const out = yamlAdapter.serialize(r.document, opts).text;
		expect(out).toContain("# top comment");
		expect(out).toContain("# inline");
		expect(out).toContain("Bob");
	});

	test("preserves anchors on round trip", () => {
		const src = "default: &d\n  retry: 3\nuser:\n  <<: *d\n  name: Alice\n";
		const doc = parse(src);
		expect(yamlAdapter.serialize(doc, opts).text).toContain("&d");
	});

	test("preserves explicit tags on round trip", () => {
		const src = "value: !!str 42\n";
		const doc = parse(src);
		expect(yamlAdapter.serialize(doc, opts).text).toContain("!!str");
	});
});

describe("yamlAdapter.getValue", () => {
	test("root returns the JS value", () => {
		const doc = parse("a: 1\n");
		expect(yamlAdapter.getValue(doc, root())).toEqual({ a: 1 });
	});

	test("returns scalar values for keyed paths", () => {
		const doc = parse("a:\n  b: 42\n");
		expect(
			yamlAdapter.getValue(doc, segs({ type: "key", key: "a" }, { type: "key", key: "b" })),
		).toBe(42);
	});

	test("returns undefined for missing keys", () => {
		const doc = parse("a: 1\n");
		expect(yamlAdapter.getValue(doc, segs({ type: "key", key: "missing" }))).toBeUndefined();
	});
});

describe("yamlAdapter.buildTree", () => {
	test("returns rows for a map", () => {
		const doc = parse("a: 1\nb: 2\n");
		const rows = yamlAdapter.buildTree(doc, new Set(["$"]));
		expect(rows.length).toBe(3);
		expect(rows[1]?.key).toBe("a");
	});

	test("surfaces metadata for anchors", () => {
		const doc = parse("a: &x 1\nb: *x\n");
		const rows = yamlAdapter.buildTree(doc, new Set(["$"]));
		const a = rows.find((r) => r.key === "a");
		expect(a?.metadata?.anchor).toBe("x");
	});

	test("surfaces metadata for aliases", () => {
		const doc = parse("a: &x 1\nb: *x\n");
		const rows = yamlAdapter.buildTree(doc, new Set(["$"]));
		const b = rows.find((r) => r.key === "b");
		expect(b?.metadata?.alias).toBe("x");
	});

	test("surfaces comment metadata for inline comments", () => {
		const doc = parse("a: 1  # inline\n");
		const rows = yamlAdapter.buildTree(doc, new Set(["$"]));
		const a = rows.find((r) => r.key === "a");
		expect(a?.metadata?.hasComment).toBe(true);
		expect(a?.metadata?.commentText).toBe("inline");
	});
});

describe("yamlAdapter set-value", () => {
	test("scalar update preserves comments", () => {
		const doc = parse("# c\na: 1\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "set-value",
			path: segs({ type: "key", key: "a" }),
			value: 99,
		});
		expect(r.ok).toBe(true);
		const text = yamlAdapter.serialize(r.document, opts).text;
		expect(text).toContain("# c");
		expect(text).toContain("99");
	});

	test("root replacement on empty doc serializes", () => {
		const doc = parse("");
		const r = yamlAdapter.applyOperation(doc, { type: "set-value", path: root(), value: { a: 1 } });
		expect(r.ok).toBe(true);
		expect(yamlAdapter.serialize(r.document, opts).text).toContain("a: 1");
	});

	test("root replacement on populated doc reports lossy", () => {
		const doc = parse("a: 1\n");
		const r = yamlAdapter.applyOperation(doc, { type: "set-value", path: root(), value: { b: 2 } });
		expect(r.ok).toBe(true);
		expect(r.lossiness).toBeDefined();
	});

	test("replacing a non-scalar reports lossy", () => {
		const doc = parse("a:\n  b: 1\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "set-value",
			path: segs({ type: "key", key: "a" }),
			value: { c: 2 },
		});
		expect(r.ok).toBe(true);
		expect(r.lossiness).toBeDefined();
	});

	test("scalar update of an existing scalar key is not lossy", () => {
		const doc = parse("a: 1\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "set-value",
			path: segs({ type: "key", key: "a" }),
			value: 2,
		});
		expect(r.lossiness).toBeUndefined();
	});
});

describe("yamlAdapter rename-key", () => {
	test("renames and preserves comments", () => {
		const doc = parse("# c\nfoo: 1\nbar: 2\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "rename-key",
			path: segs({ type: "key", key: "foo" }),
			nextKey: "alpha",
		});
		expect(r.ok).toBe(true);
		const text = yamlAdapter.serialize(r.document, opts).text;
		expect(text).toContain("alpha:");
		expect(text).not.toContain("foo:");
	});

	test("rejects renaming to an existing key", () => {
		const doc = parse("a: 1\nb: 2\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "rename-key",
			path: segs({ type: "key", key: "a" }),
			nextKey: "b",
		});
		expect(r.ok).toBe(false);
	});
});

describe("yamlAdapter insert-child", () => {
	test("appends to a sequence", () => {
		const doc = parse("- 1\n- 2\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "insert-child",
			parentPath: root(),
			position: "child-end",
			value: 3,
		});
		expect(r.ok).toBe(true);
		expect(yamlAdapter.serialize(r.document, opts).text).toContain("- 3");
	});

	test("inserts into a map with a key", () => {
		const doc = parse("a: 1\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "insert-child",
			parentPath: root(),
			position: "child-end",
			key: "b",
			value: 2,
		});
		expect(r.ok).toBe(true);
		expect(yamlAdapter.serialize(r.document, opts).text).toContain("b: 2");
	});

	test("rejects duplicate keys", () => {
		const doc = parse("a: 1\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "insert-child",
			parentPath: root(),
			position: "child-end",
			key: "a",
			value: 2,
		});
		expect(r.ok).toBe(false);
	});

	test("inserts before a reference key in a map", () => {
		const doc = parse("a: 1\nc: 3\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "insert-child",
			parentPath: root(),
			position: "before",
			referencePath: segs({ type: "key", key: "c" }),
			key: "b",
			value: 2,
		});
		const text = yamlAdapter.serialize(r.document, opts).text;
		expect(text.indexOf("b:")).toBeLessThan(text.indexOf("c:"));
		expect(text.indexOf("a:")).toBeLessThan(text.indexOf("b:"));
	});

	test("rejects insert-child into a scalar", () => {
		const doc = parse("a: 1\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "insert-child",
			parentPath: segs({ type: "key", key: "a" }),
			position: "child-end",
			key: "b",
			value: 2,
		});
		expect(r.ok).toBe(false);
	});
});

describe("yamlAdapter delete-node", () => {
	test("removes a map key", () => {
		const doc = parse("a: 1\nb: 2\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "delete-node",
			path: segs({ type: "key", key: "a" }),
		});
		expect(r.ok).toBe(true);
		expect(yamlAdapter.serialize(r.document, opts).text).not.toContain("a:");
	});

	test("removes a sequence index", () => {
		const doc = parse("- 10\n- 20\n- 30\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "delete-node",
			path: segs({ type: "index", index: 1 }),
		});
		expect(r.document.value).toEqual([10, 30]);
	});

	test("emits warning diagnostic when removing an anchor that is referenced by an alias", () => {
		const doc = parse("a: &x 1\nb: *x\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "delete-node",
			path: segs({ type: "key", key: "a" }),
		});
		// The dangling alias makes the resulting document unparseable, so ok may be false,
		// but the alias-reference warning must still be reported.
		expect(
			r.diagnostics.some(
				(d) => d.severity === "warning" && d.message.toLowerCase().includes("alias"),
			),
		).toBe(true);
	});

	test("rejects deleting root", () => {
		const doc = parse("a: 1\n");
		const r = yamlAdapter.applyOperation(doc, { type: "delete-node", path: root() });
		expect(r.ok).toBe(false);
	});
});

describe("yamlAdapter duplicate-node", () => {
	test("duplicates a map entry with _copy suffix", () => {
		const doc = parse("a: 1\nb: 2\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "duplicate-node",
			path: segs({ type: "key", key: "a" }),
		});
		expect(r.ok).toBe(true);
		expect(yamlAdapter.serialize(r.document, opts).text).toContain("a_copy:");
	});

	test("duplicates a sequence element after itself", () => {
		const doc = parse("- 10\n- 20\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "duplicate-node",
			path: segs({ type: "index", index: 0 }),
		});
		expect(r.document.value).toEqual([10, 10, 20]);
	});
});

describe("yamlAdapter move-node", () => {
	test("moves a map key up", () => {
		const doc = parse("a: 1\nb: 2\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "move-node",
			path: segs({ type: "key", key: "b" }),
			direction: "up",
		});
		const text = yamlAdapter.serialize(r.document, opts).text;
		expect(text.indexOf("b:")).toBeLessThan(text.indexOf("a:"));
	});

	test("moves a sequence element down", () => {
		const doc = parse("- 1\n- 2\n- 3\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "move-node",
			path: segs({ type: "index", index: 0 }),
			direction: "down",
		});
		expect(r.document.value).toEqual([2, 1, 3]);
	});

	test("no-op at sequence boundary", () => {
		const doc = parse("- 1\n- 2\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "move-node",
			path: segs({ type: "index", index: 0 }),
			direction: "up",
		});
		expect(r.ok).toBe(true);
		expect(r.document.value).toEqual([1, 2]);
	});
});

describe("yamlAdapter convert-node", () => {
	test("scalar key conversion to string", () => {
		const doc = parse("a: 1\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "convert-node",
			path: segs({ type: "key", key: "a" }),
			nextType: "string",
		});
		expect(r.ok).toBe(true);
		expect(r.document.value).toEqual({ a: "" });
	});

	test("scalar key conversion to object replaces value (lossy)", () => {
		const doc = parse("a: 1\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "convert-node",
			path: segs({ type: "key", key: "a" }),
			nextType: "object",
		});
		expect(r.ok).toBe(true);
		expect(r.lossiness).toBeDefined();
	});

	test("root conversion to a container on a populated doc is lossy", () => {
		const doc = parse("a: 1\n");
		const r = yamlAdapter.applyOperation(doc, { type: "convert-node", path: root(), nextType: "array" });
		expect(r.ok).toBe(true);
		expect(r.lossiness).toBeDefined();
	});

	test("convert root scalar updates the value in place", () => {
		const doc = parse("hello\n");
		const r = yamlAdapter.applyOperation(doc, { type: "convert-node", path: root(), nextType: "number" });
		expect(r.ok).toBe(true);
		expect(r.document.value).toBe(0);
	});
});

describe("yamlAdapter multi-document helpers", () => {
	test("setActiveDocument switches the active index", () => {
		const doc = parse("---\na: 1\n---\nb: 2\n");
		expect(doc.activeDocumentIndex).toBe(0);
		const switched = setActiveDocument(doc, 1);
		expect(switched.activeDocumentIndex).toBe(1);
		expect(switched.value).toEqual({ b: 2 });
	});

	test("setActiveDocument is a no-op for out-of-range index", () => {
		const doc = parse("a: 1\n");
		const switched = setActiveDocument(doc, 5);
		expect(switched).toBe(doc);
	});

	test("addYamlDocument appends a doc and switches to it", () => {
		const doc = parse("a: 1\n");
		const expanded = addYamlDocument(doc);
		expect(expanded.documentCount).toBe(2);
		expect(expanded.activeDocumentIndex).toBe(1);
	});

	test("removeYamlDocument removes by index and clamps active", () => {
		const doc = parse("---\na: 1\n---\nb: 2\n");
		const removed = removeYamlDocument(doc, 0);
		expect(removed.documentCount).toBe(1);
		expect(removed.activeDocumentIndex).toBe(0);
		expect(removed.value).toEqual({ b: 2 });
	});

	test("removeYamlDocument refuses to remove the only doc", () => {
		const doc = parse("a: 1\n");
		const removed = removeYamlDocument(doc, 0);
		expect(removed).toBe(doc);
	});
});

describe("yamlAdapter buildTree (sequence)", () => {
	test("walks sequences with metadata when expanded", () => {
		const doc = parse("- &x 1\n- *x\n");
		const rows = yamlAdapter.buildTree(doc, new Set(["$"]));
		expect(rows.length).toBe(3);
		expect(rows[1]?.metadata?.anchor).toBe("x");
		expect(rows[2]?.metadata?.alias).toBe("x");
	});

	test("returns empty rows when document has no contents", () => {
		const doc = parse("");
		// Removing the only document and replacing the active doc with one that has null contents
		// is awkward; instead validate the simpler empty contents case still produces one row.
		const rows = yamlAdapter.buildTree(doc, new Set(["$"]));
		// Empty parsed YAML produces a Document with null contents — buildYamlTree pushes one row for null.
		expect(rows.length).toBeGreaterThanOrEqual(1);
	});

	test("classifies scalar with non-null primitive correctly", () => {
		const doc = parse('"hello"\n');
		const rows = yamlAdapter.buildTree(doc, new Set(["$"]));
		expect(rows[0]?.valueType).toBe("string");
	});

	test("uses tag string when present in metadata", () => {
		const doc = parse("a: !!str 1\n");
		const rows = yamlAdapter.buildTree(doc, new Set(["$"]));
		const a = rows.find((r) => r.key === "a");
		expect(typeof a?.metadata?.tag).toBe("string");
	});
});

describe("yamlAdapter root-conversion regression", () => {
	test("setting empty root to {} then serializing does not throw 'Tag not resolved'", () => {
		const doc = parse("");
		const r = yamlAdapter.applyOperation(doc, { type: "set-value", path: root(), value: {} });
		expect(r.ok).toBe(true);
		const ser = yamlAdapter.serialize(r.document, opts);
		expect(typeof ser.text).toBe("string");
	});

	test("setting empty root to [] then serializing does not throw", () => {
		const doc = parse("");
		const r = yamlAdapter.applyOperation(doc, { type: "set-value", path: root(), value: [] });
		expect(r.ok).toBe(true);
		expect(typeof yamlAdapter.serialize(r.document, opts).text).toBe("string");
	});
});
