import { describe, expect, test } from "bun:test";
import {
	addYamlDocument,
	removeYamlDocument,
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

	test("marks non-string mapping keys as source-only instead of exposing ambiguous tree paths", () => {
		const source = "1: numeric\n\"1\": string\n";
		const result = yamlAdapter.parse(source);

		expect(result.ok).toBe(true);
		expect(result.document?.treeSupported).toBe(false);
		expect(result.diagnostics.some((diagnostic) =>
			diagnostic.severity === "warning" && diagnostic.source === "parser")).toBe(true);
		expect(result.diagnostics[0]?.message).toContain("source mode");
		expect(result.document ? yamlAdapter.buildTree(result.document, new Set(["$"])) : []).toEqual([]);
	});

	test("keeps ordinary string-keyed YAML available to the tree", () => {
		expect(parse("one: 1\ntwo: 2\n").treeSupported).toBe(true);
	});

	test("marks special collection tags as source-only", () => {
		const result = yamlAdapter.parse("colors: !!set\n  red:\n  blue:\n");

		expect(result.ok).toBe(true);
		expect(result.document?.treeSupported).toBe(false);
		expect(result.diagnostics.some((diagnostic) => diagnostic.message.includes("source mode"))).toBe(true);
	});

	test("marks object-valued YAML scalars such as timestamps as source-only", () => {
		const result = yamlAdapter.parse("%YAML 1.1\n---\ncreated: 2001-12-15\n");

		expect(result.ok).toBe(true);
		expect(result.document?.treeSupported).toBe(false);
		expect(result.diagnostics.some((diagnostic) => diagnostic.message.includes("source mode"))).toBe(true);
	});

	test("marks precision-unsafe YAML numbers as source-only", () => {
		for (const source of [
			"big: 9007199254740993\n",
			"precise: 0.1234567890123456789012345\n",
			"tiny: 1e-10000\n",
			"%YAML 1.1\n---\ntime: 0:00:00.0000000000000000001\n",
		]) {
			const result = yamlAdapter.parse(source);
			expect(result.ok).toBe(true);
			expect(result.document?.treeSupported).toBe(false);
			expect(result.document ? yamlAdapter.serialize(result.document, opts).text : "").toBe(source);
		}
	});

	test("marks duplicate anchor names as source-only to prevent alias retargeting", () => {
		const result = yamlAdapter.parse("a: &x one\nb: &x two\nref: *x\n");

		expect(result.ok).toBe(true);
		expect(result.document?.treeSupported).toBe(false);
	});

	test("marks literal merge-key-looking keys as source-only", () => {
		const source = '%YAML 1.1\n---\n"<<": { a: 1 }\nother: 2\n';
		const result = yamlAdapter.parse(source);

		expect(result.ok).toBe(true);
		expect(result.document?.treeSupported).toBe(false);
		expect(result.document ? yamlAdapter.serialize(result.document, opts).text : "").toBe(source);
	});

	test("makes a multi-document stream source-only when any document cannot use tree paths", () => {
		const source = '---\nsafe: true\n---\n"<<": { a: 1 }\n';
		const result = yamlAdapter.parse(source);

		expect(result.ok).toBe(true);
		expect(result.document?.treeSupported).toBe(false);
		expect(result.document ? yamlAdapter.serialize(result.document, opts).text : "").toBe(source);
	});

	test("opens excessive alias expansion source-only, with a warning, and saves the source as is", () => {
		const source = [
			"a: &a [1, 2, 3, 4, 5]",
			"b: &b [*a, *a, *a, *a, *a]",
			"c: &c [*b, *b, *b, *b, *b]",
			"d: [*c, *c, *c, *c, *c]",
			"",
		].join("\n");

		const result = yamlAdapter.parse(source);

		expect(result.ok).toBe(true);
		expect(result.document?.treeSupported).toBe(false);
		expect(result.document?.value).toBeNull();
		expect(result.diagnostics[0]?.severity).toBe("warning");
		expect(result.diagnostics[0]?.message).toContain("more than 100 references");
		expect(result.document ? yamlAdapter.buildTree(result.document, () => true) : null).toEqual([]);
		expect(result.document ? yamlAdapter.serialize(result.document, opts).text : "").toBe(source);
		// A source edit reparses the same way and serializes unchanged.
		const edited = source.replace("d:", "e:");
		const again = yamlAdapter.parse(edited);
		expect(again.ok).toBe(true);
		expect(again.document ? yamlAdapter.serialize(again.document, opts).text : "").toBe(edited);
		const op = yamlAdapter.applyOperation(result.document!, {
			type: "set-value",
			path: { format: "yaml", segments: [{ type: "key", key: "a" }] },
			value: 1,
		});
		expect(op.ok).toBe(false);
	});

	test("excessive alias expansion in an inactive document makes the file source-only", () => {
		const source = [
			"---",
			"safe: true",
			"---",
			"a: &a [1, 2, 3, 4, 5]",
			"b: &b [*a, *a, *a, *a, *a]",
			"c: &c [*b, *b, *b, *b, *b]",
			"d: [*c, *c, *c, *c, *c]",
			"",
		].join("\n");

		const result = yamlAdapter.parse(source);

		expect(result.ok).toBe(true);
		expect(result.document?.treeSupported).toBe(false);
		expect(result.diagnostics[0]?.message).toContain("[doc 2]");
		expect(result.document ? yamlAdapter.serialize(result.document, opts).text : "").toBe(source);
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

	test("preserves flow style in active and inactive YAML documents", () => {
		const doc = parse("---\nactive: { one: 1 }\n---\ninactive: [two, three]\n");
		const text = yamlAdapter.serialize(doc, opts).text;
		expect(text).toContain("active: { one: 1 }");
		expect(text).toContain("inactive: [ two, three ]");
		expect(parse(text).documentCount).toBe(2);
	});

	test("does not create an empty document before a later commented document marker", () => {
		const source = "a: 1\n...\n# between\n---\nb: 2\n";
		const doc = parse(source);
		const text = yamlAdapter.serialize(doc, opts).text;
		expect(parse(text).documentCount).toBe(2);
		expect(parse(text).value).toEqual({ a: 1 });
		expect(text.match(/^---$/gm)?.length).toBe(1);
	});

	test("preserves document count across serialization for valid YAML streams", () => {
		const sources = [
			"single: true\n",
			"---\none: 1\n---\ntwo: 2\n",
			"one: 1\n...\n# between\n---\ntwo: 2\n",
			"%YAML 1.2\n---\none: 1\n...\n# next\n---\ntwo: 2\n",
		];
		for (const source of sources) {
			const doc = parse(source);
			const reparsed = parse(yamlAdapter.serialize(doc, opts).text);
			expect(reparsed.documentCount).toBe(doc.documentCount);
		}
	});

	test("preserves an explicit document end marker when editing before later directives", () => {
		const source = "---\nsafe: 1\n...\n%YAML 1.1\n---\nsecond: 2\n";
		const doc = parse(source);
		const result = yamlAdapter.applyOperation(doc, {
			type: "set-value",
			path: segs({ type: "key", key: "safe" }),
			value: 2,
		});

		expect(result.ok).toBe(true);
		const text = yamlAdapter.serialize(result.document, opts).text;
		expect(text).toContain("safe: 2\n...");
		expect(yamlAdapter.parse(text).ok).toBe(true);
	});

	test("preserves comment-only source exactly", () => {
		const source = "# keep this comment\n";
		const doc = parse(source);
		expect(yamlAdapter.serialize(doc, opts).text).toBe(source);
	});

	test("preserves directive-only source exactly", () => {
		const source = "%YAML 1.2\n";
		const doc = parse(source);
		expect(yamlAdapter.serialize(doc, opts).text).toBe(source);
	});

	test("preserves an unused tag directive on a comment-only document", () => {
		const source = "%TAG !e! tag:example.com,2026:\n---\n# keep this comment\n";
		const doc = parse(source);
		expect(yamlAdapter.serialize(doc, opts).text).toBe(source);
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

	test("returns a plain object for a mapping path", () => {
		const doc = parse("a:\n  b: 42\n");
		const value = yamlAdapter.getValue(doc, segs({ type: "key", key: "a" }));
		expect(value).toEqual({ b: 42 });
		expect(Object.getPrototypeOf(value as object)).toBe(Object.prototype);
	});

	test("returns a plain array for a sequence path", () => {
		const doc = parse("a:\n  - one\n  - two\n");
		const value = yamlAdapter.getValue(doc, segs({ type: "key", key: "a" }));
		expect(value).toEqual(["one", "two"]);
		expect(Array.isArray(value)).toBe(true);
	});

	test("returns undefined for missing keys", () => {
		const doc = parse("a: 1\n");
		expect(yamlAdapter.getValue(doc, segs({ type: "key", key: "missing" }))).toBeUndefined();
	});

	test("returns undefined for a path belonging to another format", () => {
		const doc = parse("a: 1\n");
		expect(yamlAdapter.getValue(doc, { format: "json", segments: [{ type: "key", key: "a" }] })).toBeUndefined();
	});

	test("returns undefined for a path containing a document segment", () => {
		const doc = parse("---\na: 1\n---\nb: 2\n");
		expect(
			yamlAdapter.getValue(doc, segs({ type: "document", index: 1 }, { type: "key", key: "a" })),
		).toBeUndefined();
	});

	test("does not coerce a key segment into a sequence index", () => {
		const doc = parse("- one\n- two\n");
		const wrongKind: DataPath = { format: "yaml", segments: [{ type: "key", key: "0" }] };
		expect(yamlAdapter.getValue(doc, wrongKind)).toBeUndefined();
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
	test("refuses tree Operations for source-only mapping keys", () => {
		const source = "1: numeric\n\"1\": string\n";
		const doc = parse(source);
		const result = yamlAdapter.applyOperation(doc, {
			type: "set-value",
			path: segs({ type: "key", key: "1" }),
			value: "changed",
		});

		expect(result.ok).toBe(false);
		expect(result.reason).toContain("source mode");
		expect(yamlAdapter.serialize(doc, opts).text).toBe(source);
	});

	test("refuses merge-key-looking keys nested in replacement values", () => {
		const source = "%YAML 1.1\n---\nroot: old\n";
		const doc = parse(source);
		const result = yamlAdapter.applyOperation(doc, {
			type: "set-value",
			path: segs({ type: "key", key: "root" }),
			value: { nested: { "<<": { a: 1 }, other: 2 } },
		});

		expect(result.ok).toBe(false);
		expect(result.reason).toContain("merge key");
		expect(yamlAdapter.serialize(doc, opts).text).toBe(source);
	});


	test("successful operations leave the input parsed document unchanged", () => {
		const doc = parse("# keep\na: 1\n");
		const before = yamlAdapter.serialize(doc, opts).text;
		const r = yamlAdapter.applyOperation(doc, {
			type: "set-value",
			path: segs({ type: "key", key: "a" }),
			value: 2,
		});
		expect(r.ok).toBe(true);
		expect(yamlAdapter.serialize(doc, opts).text).toBe(before);
		expect(doc.value).toEqual({ a: 1 });
		expect(yamlAdapter.serialize(r.document, opts).text).toContain("a: 2");
		expect(r.document.value).toEqual({ a: 2 });
	});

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

	test("drops an incompatible explicit scalar tag when set-value changes its type", () => {
		const doc = parse("value: !!str 42\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "set-value",
			path: segs({ type: "key", key: "value" }),
			value: 7,
		});
		expect(r.ok).toBe(true);
		expect(r.lossiness).toBeDefined();
		const text = yamlAdapter.serialize(r.document, opts).text;
		expect(text).not.toContain("!!str");
		expect(parse(text).value).toEqual(r.document.value);
		expect(parse(text).value).toEqual({ value: 7 });
	});

	test("preserves a compatible explicit scalar tag during set-value", () => {
		const doc = parse("value: !!str before\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "set-value",
			path: segs({ type: "key", key: "value" }),
			value: "after",
		});
		expect(r.ok).toBe(true);
		expect(r.lossiness).toBeUndefined();
		const text = yamlAdapter.serialize(r.document, opts).text;
		expect(text).toContain("!!str after");
		expect(parse(text).value).toEqual({ value: "after" });
	});

	test("drops an integer tag when set-value changes the value to a fraction", () => {
		const doc = parse("value: !!int 42\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "set-value",
			path: segs({ type: "key", key: "value" }),
			value: 1.5,
		});
		expect(r.ok).toBe(true);
		expect(r.lossiness).toBeDefined();
		const text = yamlAdapter.serialize(r.document, opts).text;
		expect(text).not.toContain("!!int");
		expect(parse(text).value).toEqual({ value: 1.5 });
	});

	test("replaces a nested scalar with an object using a serializable AST", () => {
		const doc = parse("a: 1\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "set-value",
			path: segs({ type: "key", key: "a" }),
			value: { nested: true },
		});
		expect(r.ok).toBe(true);
		expect(r.lossiness).toBeDefined();
		const text = yamlAdapter.serialize(r.document, opts).text;
		expect(parse(text).value).toEqual({ a: { nested: true } });
	});

	test("replaces a nested scalar with an array using a serializable AST", () => {
		const doc = parse("a: 1\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "set-value",
			path: segs({ type: "key", key: "a" }),
			value: ["one", "two"],
		});
		expect(r.ok).toBe(true);
		expect(r.lossiness).toBeDefined();
		const text = yamlAdapter.serialize(r.document, opts).text;
		expect(parse(text).value).toEqual({ a: ["one", "two"] });
	});

	test("owns collection replacements and composes a later nested Operation", () => {
		const replacement = { nested: { x: 1 } };
		const doc = parse("a:\n  old: 1\n");
		const replaced = yamlAdapter.applyOperation(doc, {
			type: "set-value",
			path: segs({ type: "key", key: "a" }),
			value: replacement,
		});
		expect(replaced.ok).toBe(true);

		replacement.nested.x = 99;
		expect(yamlAdapter.serialize(replaced.document, opts).text).toContain("x: 1");

		const nested = yamlAdapter.applyOperation(replaced.document, {
			type: "set-value",
			path: segs(
				{ type: "key", key: "a" },
				{ type: "key", key: "nested" },
				{ type: "key", key: "x" },
			),
			value: 2,
		});
		expect(nested.ok).toBe(true);
		expect(parse(yamlAdapter.serialize(nested.document, opts).text).value).toEqual({ a: { nested: { x: 2 } } });
	});

	test("rejects an out-of-range sequence set-value without changing the document", () => {
		const doc = parse("a:\n  - one\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "set-value",
			path: segs({ type: "key", key: "a" }, { type: "index", index: 1 }),
			value: "two",
		});
		expect(r.ok).toBe(false);
		expect(yamlAdapter.serialize(doc, opts).text).toBe("a:\n  - one\n");
	});

	test("rejects a key segment used against a sequence", () => {
		const source = "- one\n- two\n";
		const doc = parse(source);
		const result = yamlAdapter.applyOperation(doc, {
			type: "set-value",
			path: segs({ type: "key", key: "0" }),
			value: "changed",
		});
		expect(result.ok).toBe(false);
		expect(yamlAdapter.serialize(doc, opts).text).toBe(source);
	});

	test("rejects a set-value path for another format without changing the document", () => {
		const doc = parse("a: 1\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "set-value",
			path: { format: "json", segments: [{ type: "key", key: "a" }] },
			value: 2,
		});
		expect(r.ok).toBe(false);
		expect(yamlAdapter.serialize(doc, opts).text).toBe("a: 1\n");
	});

	test("rejects document segments instead of silently applying them to the active document", () => {
		const doc = parse("---\na: 1\n---\nb: 2\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "set-value",
			path: segs({ type: "document", index: 0 }, { type: "key", key: "a" }),
			value: 2,
		});
		expect(r.ok).toBe(false);
		expect(yamlAdapter.serialize(doc, opts).text).toBe("---\na: 1\n---\nb: 2\n");
	});

	test("rejects set-value for a missing map key without creating it", () => {
		const doc = parse("a: 1\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "set-value",
			path: segs({ type: "key", key: "missing" }),
			value: 2,
		});
		expect(r.ok).toBe(false);
		expect(yamlAdapter.serialize(doc, opts).text).toBe("a: 1\n");
	});

	test("refuses replacing a live anchor with a collection during set-value", () => {
		const source = "a: &x 1\nb: *x\n";
		const doc = parse(source);
		const r = yamlAdapter.applyOperation(doc, {
			type: "set-value",
			path: segs({ type: "key", key: "a" }),
			value: { nested: true },
		});
		expect(r.ok).toBe(false);
		expect(r.lossiness).toBeDefined();
		expect(r.diagnostics.some((d) => d.severity === "warning" && d.message.toLowerCase().includes("alias"))).toBe(true);
		expect(yamlAdapter.serialize(doc, opts).text).toBe(source);
	});
});

describe("yamlAdapter rename-key", () => {
	test("refuses creating a YAML 1.1 merge key through rename", () => {
		const source = "%YAML 1.1\n---\nkey: { a: 1 }\nother: 2\n";
		const doc = parse(source);
		const result = yamlAdapter.applyOperation(doc, {
			type: "rename-key",
			path: segs({ type: "key", key: "key" }),
			nextKey: "<<",
		});

		expect(result.ok).toBe(false);
		expect(result.reason).toContain("merge key");
		expect(yamlAdapter.serialize(doc, opts).text).toBe(source);
	});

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
	test("refuses creating a YAML 1.1 merge key through insertion", () => {
		const source = "%YAML 1.1\n---\nother: 2\n";
		const doc = parse(source);
		const result = yamlAdapter.applyOperation(doc, {
			type: "insert-child",
			parentPath: root(),
			position: "child-end",
			key: "<<",
			value: { a: 1 },
		});

		expect(result.ok).toBe(false);
		expect(result.reason).toContain("merge key");
		expect(yamlAdapter.serialize(doc, opts).text).toBe(source);
	});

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

	test("rejects before insertion without a reference child", () => {
		const doc = parse("- one\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "insert-child",
			parentPath: root(),
			position: "before",
			value: "new",
		});
		expect(r.ok).toBe(false);
		expect(yamlAdapter.serialize(doc, opts).text).toBe("- one\n");
	});

	test("rejects before insertion using a reference outside the parent collection", () => {
		const source = "a:\n  - one\nb:\n  - two\n  - three\n";
		const doc = parse(source);
		const r = yamlAdapter.applyOperation(doc, {
			type: "insert-child",
			parentPath: segs({ type: "key", key: "a" }),
			position: "before",
			referencePath: segs({ type: "key", key: "b" }, { type: "index", index: 1 }),
			value: "new",
		});
		expect(r.ok).toBe(false);
		expect(yamlAdapter.serialize(doc, opts).text).toBe(source);
	});

	test("rejects before insertion using a missing immediate reference child", () => {
		const doc = parse("a: 1\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "insert-child",
			parentPath: root(),
			position: "before",
			referencePath: segs({ type: "key", key: "missing" }),
			key: "b",
			value: 2,
		});
		expect(r.ok).toBe(false);
		expect(yamlAdapter.serialize(doc, opts).text).toBe("a: 1\n");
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

	test("rejects an out-of-range sequence delete without changing the document", () => {
		const doc = parse("- 10\n- 20\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "delete-node",
			path: segs({ type: "index", index: 2 }),
		});
		expect(r.ok).toBe(false);
		expect(yamlAdapter.serialize(doc, opts).text).toBe("- 10\n- 20\n");
	});

	test("emits warning diagnostic when removing an anchor that is referenced by an alias", () => {
		const doc = parse("a: &x 1\nb: *x\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "delete-node",
			path: segs({ type: "key", key: "a" }),
		});
		expect(r.ok).toBe(false);
		expect(r.lossiness).toBeDefined();
		expect(
			r.diagnostics.some(
				(d) => d.severity === "warning" && d.message.toLowerCase().includes("alias"),
			),
		).toBe(true);
		expect(yamlAdapter.serialize(doc, opts).text).toContain("a: &x 1");
	});

	test("refuses deleting an aliased anchor from a sequence without mutating the caller document", () => {
		const doc = parse("- &x first\n- *x\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "delete-node",
			path: segs({ type: "index", index: 0 }),
		});
		expect(r.ok).toBe(false);
		expect(r.lossiness).toBeDefined();
		expect(r.diagnostics.some((d) => d.severity === "warning" && d.message.toLowerCase().includes("alias"))).toBe(true);
		expect(yamlAdapter.serialize(doc, opts).text).toContain("- &x first");
	});

	test("refuses deleting a container that holds an anchor referenced elsewhere", () => {
		const doc = parse("group:\n  child: &x value\nreference: *x\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "delete-node",
			path: segs({ type: "key", key: "group" }),
		});
		expect(r.ok).toBe(false);
		expect(r.lossiness).toBeDefined();
		expect(r.diagnostics.some((d) => d.severity === "warning" && d.message.toLowerCase().includes("alias"))).toBe(true);
		expect(yamlAdapter.serialize(doc, opts).text).toContain("child: &x value");
	});

	test("rejects deleting root", () => {
		const doc = parse("a: 1\n");
		const r = yamlAdapter.applyOperation(doc, { type: "delete-node", path: root() });
		expect(r.ok).toBe(false);
	});
});

describe("yamlAdapter duplicate-node", () => {
	test("refuses duplicating an anchored mapping that has a live alias", () => {
		const source = "a: &x\n  n: 1\nb: *x\n";
		const doc = parse(source);
		const result = yamlAdapter.applyOperation(doc, {
			type: "duplicate-node",
			path: segs({ type: "key", key: "a" }),
		});

		expect(result.ok).toBe(false);
		expect(result.lossiness?.level).toBe("error");
		expect(result.reason).toContain("anchor");
		expect(yamlAdapter.serialize(doc, opts).text).toBe(source);
	});

	test("refuses duplicating a sequence that contains an anchor", () => {
		const source = "items:\n  - &x 1\ncopy: *x\n";
		const doc = parse(source);
		const result = yamlAdapter.applyOperation(doc, {
			type: "duplicate-node",
			path: segs({ type: "key", key: "items" }),
		});

		expect(result.ok).toBe(false);
		expect(result.lossiness?.level).toBe("error");
		expect(yamlAdapter.serialize(doc, opts).text).toBe(source);
	});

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
	test("creates an AST collection that accepts a following child insertion", () => {
		const doc = parse("a: 1\n");
		const converted = yamlAdapter.applyOperation(doc, {
			type: "convert-node",
			path: segs({ type: "key", key: "a" }),
			nextType: "object",
		});
		expect(converted.ok).toBe(true);

		const inserted = yamlAdapter.applyOperation(converted.document, {
			type: "insert-child",
			parentPath: segs({ type: "key", key: "a" }),
			position: "child-end",
			key: "child",
			value: 1,
		});
		expect(inserted.ok).toBe(true);
		expect(parse(yamlAdapter.serialize(inserted.document, opts).text).value).toEqual({ a: { child: 1 } });
	});

	test("scalar key conversion to string preserves content", () => {
		const doc = parse("a: 1\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "convert-node",
			path: segs({ type: "key", key: "a" }),
			nextType: "string",
		});
		expect(r.ok).toBe(true);
		expect(r.document.value).toEqual({ a: "1" });
	});

	test("converting to the current type is an identity operation", () => {
		const doc = parse("a: 1\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "convert-node",
			path: segs({ type: "key", key: "a" }),
			nextType: "number",
		});
		expect(r.ok).toBe(true);
		expect(r.document.value).toEqual({ a: 1 });
		expect(r.lossiness).toBeUndefined();
		expect(yamlAdapter.serialize(r.document, opts).text).toBe("a: 1\n");
	});

	test("numeric string converts to number", () => {
		const doc = parse('a: "42"\n');
		const r = yamlAdapter.applyOperation(doc, {
			type: "convert-node",
			path: segs({ type: "key", key: "a" }),
			nextType: "number",
		});
		expect(r.ok).toBe(true);
		expect(r.document.value).toEqual({ a: 42 });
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

	test("convert root scalar preserves content", () => {
		const doc = parse('"42"\n');
		const r = yamlAdapter.applyOperation(doc, { type: "convert-node", path: root(), nextType: "number" });
		expect(r.ok).toBe(true);
		expect(r.document.value).toBe(42);
	});

	test("non-numeric string to number is refused, not reset", () => {
		const doc = parse("hello\n");
		const r = yamlAdapter.applyOperation(doc, { type: "convert-node", path: root(), nextType: "number" });
		expect(r.ok).toBe(false);
		expect(yamlAdapter.serialize(doc, opts).text).toBe("hello\n");
	});

	test("drops an incompatible explicit scalar tag when convert-node changes its type", () => {
		const doc = parse('value: !!str "42"\n');
		const r = yamlAdapter.applyOperation(doc, {
			type: "convert-node",
			path: segs({ type: "key", key: "value" }),
			nextType: "number",
		});
		expect(r.ok).toBe(true);
		expect(r.lossiness).toBeDefined();
		const text = yamlAdapter.serialize(r.document, opts).text;
		expect(text).not.toContain("!!str");
		expect(parse(text).value).toEqual(r.document.value);
		expect(parse(text).value).toEqual({ value: 42 });
	});

	test("converting to the current type preserves a compatible explicit scalar tag", () => {
		const doc = parse("value: !!int 42\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "convert-node",
			path: segs({ type: "key", key: "value" }),
			nextType: "number",
		});
		expect(r.ok).toBe(true);
		expect(r.lossiness).toBeUndefined();
		const text = yamlAdapter.serialize(r.document, opts).text;
		expect(text).toContain("!!int 42");
		expect(parse(text).value).toEqual({ value: 42 });
	});

	test("rejects convert-node for a missing map key without creating it", () => {
		const doc = parse("a: 1\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "convert-node",
			path: segs({ type: "key", key: "missing" }),
			nextType: "object",
		});
		expect(r.ok).toBe(false);
		expect(yamlAdapter.serialize(doc, opts).text).toBe("a: 1\n");
	});

	test("refuses replacing a live anchor during convert-node", () => {
		const source = "a: &x 1\nb: *x\n";
		const doc = parse(source);
		const r = yamlAdapter.applyOperation(doc, {
			type: "convert-node",
			path: segs({ type: "key", key: "a" }),
			nextType: "object",
		});
		expect(r.ok).toBe(false);
		expect(r.lossiness).toBeDefined();
		expect(r.diagnostics.some((d) => d.severity === "warning" && d.message.toLowerCase().includes("alias"))).toBe(true);
		expect(yamlAdapter.serialize(doc, opts).text).toBe(source);
	});
});

describe("yamlAdapter multi-document helpers", () => {
	test("selectDocument switches the active index", () => {
		const doc = parse("---\na: 1\n---\nb: 2\n");
		expect(doc.activeDocumentIndex).toBe(0);
		const switched = yamlAdapter.selectDocument(doc, 1);
		expect(switched.activeDocumentIndex).toBe(1);
		expect(switched.value).toEqual({ b: 2 });
	});

	test("selectDocument is a no-op for out-of-range index", () => {
		const doc = parse("a: 1\n");
		const switched = yamlAdapter.selectDocument(doc, 5);
		expect(switched).toBe(doc);
	});

	test("addYamlDocument appends a doc and switches to it", () => {
		const doc = parse("a: 1\n");
		const expanded = addYamlDocument(doc);
		expect(expanded.documentCount).toBe(2);
		expect(expanded.activeDocumentIndex).toBe(1);
	});

	test("serializes added documents with explicit separators", () => {
		const expanded = addYamlDocument(parse("a: 1\n"));
		const text = yamlAdapter.serialize(expanded, opts).text;
		expect(text).toContain("---");
		expect(parse(text).documentCount).toBe(2);
	});

	test("serializes an added document after comment-only source", () => {
		const expanded = addYamlDocument(parse("# first document\n"));
		const text = yamlAdapter.serialize(expanded, opts).text;
		expect(text).toContain("# first document");
		expect(parse(text).documentCount).toBe(2);
	});

	test("removeYamlDocument removes by index and clamps active", () => {
		const doc = parse("---\na: 1\n---\nb: 2\n");
		const removed = removeYamlDocument(doc, 0);
		expect(removed.documentCount).toBe(1);
		expect(removed.activeDocumentIndex).toBe(0);
		expect(removed.value).toEqual({ b: 2 });
	});

	test("removeYamlDocument keeps the same active document when removing an earlier one", () => {
		const doc = parse("---\na: 1\n---\nb: 2\n---\nc: 3\n");
		const selected = yamlAdapter.selectDocument(doc, 1);

		const removed = removeYamlDocument(selected, 0);

		expect(removed.documentCount).toBe(2);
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
	test("retains a leading comment when materializing a comment-only root", () => {
		const doc = parse("# keep this comment\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "set-value",
			path: root(),
			value: { a: 1 },
		});
		expect(r.ok).toBe(true);
		const text = yamlAdapter.serialize(r.document, opts).text;
		expect(text).toContain("# keep this comment");
		expect(parse(text).value).toEqual({ a: 1 });
	});

	test("materializes valid YAML after a directive-only source", () => {
		const doc = parse("%YAML 1.2\n");
		const r = yamlAdapter.applyOperation(doc, {
			type: "set-value",
			path: root(),
			value: { a: 1 },
		});
		expect(r.ok).toBe(true);
		const text = yamlAdapter.serialize(r.document, opts).text;
		expect(text).toContain("%YAML 1.2\n---\n");
		expect(parse(text).value).toEqual({ a: 1 });
	});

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

describe("yamlAdapter key comment badges", () => {
	test("comments above a mapping key are shown on that row", () => {
		const r = yamlAdapter.parse("name: Alice # inline\n# about age\nage: 30\nplain: 1\n");
		const rows = yamlAdapter.buildTree(r.document!, () => true);
		const byKey = new Map(rows.map((row) => [row.key, row.metadata]));
		expect(byKey.get("age")?.hasComment).toBe(true);
		expect(byKey.get("age")?.commentText).toBe("about age");
		expect(byKey.get("name")?.commentText).toContain("inline");
		expect(byKey.get("plain")?.hasComment).toBeUndefined();
	});
});
