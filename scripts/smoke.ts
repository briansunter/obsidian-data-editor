import { jsonAdapter } from "../src/adapters/jsonAdapter";
import { yamlAdapter } from "../src/adapters/yamlAdapter";
import { pathToCanonicalId, type DataPath } from "../src/model/path";

function expect(label: string, actual: unknown, expected: unknown): void {
	const a = JSON.stringify(actual);
	const e = JSON.stringify(expected);
	if (a !== e) {
		console.error(`FAIL ${label}: got ${a}, expected ${e}`);
		process.exit(1);
	}
	console.log(`ok ${label}`);
}

// JSON adapter: parse → set scalar → rename key → insert → serialize
{
	const r = jsonAdapter.parse('{"a":1,"b":[2,3]}');
	if (!r.ok || !r.document) throw new Error("parse failed");
	expect("json parse value", r.document.value, { a: 1, b: [2, 3] });

	const setOp = jsonAdapter.applyOperation(r.document, {
		type: "set-value",
		path: { format: "json", segments: [{ type: "key", key: "a" }] },
		value: 99,
	});
	expect("json set-value", setOp.document.value, { a: 99, b: [2, 3] });

	const renameOp = jsonAdapter.applyOperation(setOp.document, {
		type: "rename-key",
		path: { format: "json", segments: [{ type: "key", key: "a" }] },
		nextKey: "alpha",
	});
	expect("json rename-key preserves order", Object.keys(renameOp.document.value as Record<string, unknown>), ["alpha", "b"]);

	const insertOp = jsonAdapter.applyOperation(renameOp.document, {
		type: "insert-child",
		parentPath: { format: "json", segments: [{ type: "key", key: "b" }] },
		position: "child-end",
		value: 4,
	});
	expect("json array append", insertOp.document.value, { alpha: 99, b: [2, 3, 4] });

	const ser = jsonAdapter.serialize(insertOp.document, { jsonIndent: 2, jsonTrailingNewline: false });
	// Tree edits splice the original compact source instead of reformatting it.
	expect("json serialize", ser.text, '{"alpha":99,"b":[2,3,4]}');
}

// JSON adapter: tree flattening
{
	const r = jsonAdapter.parse('{"x":{"y":1}}');
	if (!r.ok || !r.document) throw new Error("parse failed");
	const expanded = new Set<string>(["$", "$/k:x"]);
	const rows = jsonAdapter.buildTree(r.document, expanded);
	expect("json tree row count", rows.length, 3);
	expect("json tree leaf type", rows[2]?.valueType, "number");
}

// YAML adapter: parse → preserve comments on scalar edit
{
	const src = "# top comment\nname: Alice  # inline\nage: 30\n";
	const r = yamlAdapter.parse(src);
	if (!r.ok || !r.document) throw new Error("yaml parse failed");

	const namePath: DataPath = { format: "yaml", segments: [{ type: "key", key: "name" }] };
	const setOp = yamlAdapter.applyOperation(r.document, { type: "set-value", path: namePath, value: "Bob" });
	const ser = yamlAdapter.serialize(setOp.document, { jsonIndent: 2, jsonTrailingNewline: false });
	if (!ser.text.includes("# top comment")) {
		console.error("FAIL yaml comments dropped");
		process.exit(1);
	}
	if (!ser.text.includes("Bob")) {
		console.error("FAIL yaml value not updated");
		process.exit(1);
	}
	console.log("ok yaml preserves comments on scalar edit");
}

// YAML adapter: anchors round-trip
{
	const src = "default: &d\n  retry: 3\nuser:\n  <<: *d\n  name: Alice\n";
	const r = yamlAdapter.parse(src);
	if (!r.ok || !r.document) throw new Error("yaml anchor parse failed");
	const ser = yamlAdapter.serialize(r.document, { jsonIndent: 2, jsonTrailingNewline: false });
	if (!ser.text.includes("&d")) {
		console.error("FAIL yaml anchor lost");
		process.exit(1);
	}
	console.log("ok yaml anchor preserved on round-trip");
}

// Path canonical ID: keys with "/" or ":" don't collide with nested paths
{
	const idA: DataPath = { format: "json", segments: [{ type: "key", key: "a/k:b" }] };
	const idB: DataPath = {
		format: "json",
		segments: [
			{ type: "key", key: "a" },
			{ type: "key", key: "b" },
		],
	};
	const a = pathToCanonicalId(idA);
	const b = pathToCanonicalId(idB);
	if (a === b) {
		console.error(`FAIL path id collision: ${a} === ${b}`);
		process.exit(1);
	}
	console.log("ok path canonical id avoids collision for keys with separators");
}

// YAML adapter: empty doc + create root object (regression for "Tag not resolved")
{
	const r = yamlAdapter.parse("");
	if (!r.ok || !r.document) throw new Error("empty yaml parse failed");

	const rootPath: DataPath = { format: "yaml", segments: [] };
	const setOp = yamlAdapter.applyOperation(r.document, { type: "set-value", path: rootPath, value: {} });
	if (!setOp.ok) {
		console.error(`FAIL empty yaml root set-value: ${setOp.reason}`);
		process.exit(1);
	}
	const ser = yamlAdapter.serialize(setOp.document, { jsonIndent: 2, jsonTrailingNewline: false });
	if (typeof ser.text !== "string") {
		console.error("FAIL empty yaml serialize");
		process.exit(1);
	}
	console.log("ok yaml empty root → object serializes");
}

// YAML adapter: empty doc + create root array
{
	const r = yamlAdapter.parse("");
	if (!r.ok || !r.document) throw new Error("empty yaml parse failed");

	const rootPath: DataPath = { format: "yaml", segments: [] };
	const setOp = yamlAdapter.applyOperation(r.document, { type: "set-value", path: rootPath, value: [] });
	if (!setOp.ok) {
		console.error(`FAIL empty yaml root set-array: ${setOp.reason}`);
		process.exit(1);
	}
	yamlAdapter.serialize(setOp.document, { jsonIndent: 2, jsonTrailingNewline: false });
	console.log("ok yaml empty root → array serializes");
}

// YAML adapter: empty doc materialized with first key serializes as block YAML,
// not a flow `{}` placeholder (regression for "saves as JSON not YAML")
{
	const r = yamlAdapter.parse("");
	if (!r.ok || !r.document) throw new Error("empty yaml parse failed");

	const rootPath: DataPath = { format: "yaml", segments: [] };
	const setOp = yamlAdapter.applyOperation(r.document, {
		type: "set-value",
		path: rootPath,
		value: { key: null },
	});
	if (!setOp.ok) {
		console.error(`FAIL materialize root with first key: ${setOp.reason}`);
		process.exit(1);
	}
	const ser = yamlAdapter.serialize(setOp.document, { jsonIndent: 2, jsonTrailingNewline: true });
	if (ser.text.includes("{}") || ser.text.includes("{ ")) {
		console.error(`FAIL materialized root contains flow-style: ${JSON.stringify(ser.text)}`);
		process.exit(1);
	}
	if (!ser.text.includes("key:")) {
		console.error(`FAIL materialized root missing key: ${JSON.stringify(ser.text)}`);
		process.exit(1);
	}
	console.log("ok yaml deferred root materializes as block YAML");

	const arrOp = yamlAdapter.applyOperation(r.document, {
		type: "set-value",
		path: rootPath,
		value: [null],
	});
	const arrSer = yamlAdapter.serialize(arrOp.document, { jsonIndent: 2, jsonTrailingNewline: true });
	if (arrSer.text.includes("[]") || arrSer.text.includes("[ ")) {
		console.error(`FAIL materialized array root contains flow-style: ${JSON.stringify(arrSer.text)}`);
		process.exit(1);
	}
	if (!arrSer.text.startsWith("-")) {
		console.error(`FAIL materialized array root not block-style: ${JSON.stringify(arrSer.text)}`);
		process.exit(1);
	}
	console.log("ok yaml deferred array root materializes as block YAML");
}

// JSON adapter: sort keys on format
{
	const r = jsonAdapter.parse('{"b":1,"a":{"d":4,"c":3}}');
	if (!r.ok || !r.document) throw new Error("parse failed");
	const ser = jsonAdapter.serialize(r.document, {
		jsonIndent: 2,
		jsonTrailingNewline: false,
		jsonSortKeysOnFormat: true,
	});
	expect("json sort keys on format", ser.text, '{\n  "a": {\n    "c": 3,\n    "d": 4\n  },\n  "b": 1\n}');
}

console.log("\nAll smoke tests passed");
