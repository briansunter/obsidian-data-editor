import { describe, expect, test } from "bun:test";
import {
	buildTreeRows,
	childCountOf,
	classifyValue,
	collectExpandableIds,
	valuePreview,
} from "../src/model/tree";

describe("classifyValue", () => {
	test("classifies primitives", () => {
		expect(classifyValue("hi")).toBe("string");
		expect(classifyValue(1)).toBe("number");
		expect(classifyValue(true)).toBe("boolean");
		expect(classifyValue(null)).toBe("null");
	});

	test("classifies containers", () => {
		expect(classifyValue([])).toBe("array");
		expect(classifyValue({})).toBe("object");
	});

	test("undefined falls back to null", () => {
		expect(classifyValue(undefined)).toBe("null");
	});
});

describe("valuePreview", () => {
	test("object preview shows key count", () => {
		expect(valuePreview({ a: 1, b: 2 }, "object")).toBe("{2}");
	});

	test("array preview shows length", () => {
		expect(valuePreview([1, 2, 3], "array")).toBe("[3]");
	});

	test("null preview is the literal string", () => {
		expect(valuePreview(null, "null")).toBe("null");
	});

	test("string preview is JSON-quoted", () => {
		expect(valuePreview("hello", "string")).toBe('"hello"');
	});

	test("string preview truncates long values with ellipsis", () => {
		const long = "a".repeat(100);
		const preview = valuePreview(long, "string");
		expect(preview.endsWith("…")).toBe(true);
		expect(preview.length).toBeLessThan(long.length);
	});

	test("number/boolean previews use String()", () => {
		expect(valuePreview(42, "number")).toBe("42");
		expect(valuePreview(false, "boolean")).toBe("false");
	});
});

describe("childCountOf", () => {
	test("array length", () => {
		expect(childCountOf([1, 2, 3])).toBe(3);
	});

	test("object key count", () => {
		expect(childCountOf({ a: 1, b: 2 })).toBe(2);
	});

	test("scalars have zero", () => {
		expect(childCountOf("hi")).toBe(0);
		expect(childCountOf(null)).toBe(0);
		expect(childCountOf(0)).toBe(0);
	});
});

describe("buildTreeRows", () => {
	test("returns a single root row when nothing is expanded", () => {
		const rows = buildTreeRows({ a: 1, b: 2 }, "json", new Set());
		expect(rows.length).toBe(1);
		expect(rows[0]?.kind).toBe("object");
		expect(rows[0]?.childCount).toBe(2);
		expect(rows[0]?.expandable).toBe(true);
	});

	test("expands children when root is in expanded set", () => {
		const rows = buildTreeRows({ a: 1, b: { c: 2 } }, "json", new Set(["$"]));
		expect(rows.length).toBe(3);
		expect(rows[1]?.key).toBe("a");
		expect(rows[2]?.key).toBe("b");
		expect(rows[2]?.expandable).toBe(true);
	});

	test("expands nested objects when their id is in expanded set", () => {
		const rows = buildTreeRows({ a: { b: 1 } }, "json", new Set(["$", "$/k:a"]));
		expect(rows.length).toBe(3);
		expect(rows[2]?.key).toBe("b");
		expect(rows[2]?.depth).toBe(2);
	});

	test("expands array indices and uses index field", () => {
		const rows = buildTreeRows([10, 20], "json", new Set(["$"]));
		expect(rows.length).toBe(3);
		expect(rows[1]?.index).toBe(0);
		expect(rows[2]?.index).toBe(1);
		expect(rows[1]?.key).toBeNull();
	});

	test("a scalar root produces one non-expandable row", () => {
		const rows = buildTreeRows("hello", "json", new Set(["$"]));
		expect(rows.length).toBe(1);
		expect(rows[0]?.expandable).toBe(false);
		expect(rows[0]?.valueType).toBe("string");
	});

	test("empty object/array roots are not expanded even if expanded set says so", () => {
		const rows = buildTreeRows({}, "json", new Set(["$"]));
		expect(rows.length).toBe(1);
		expect(rows[0]?.childCount).toBe(0);
	});
});

describe("collectExpandableIds", () => {
	test("collects ids for every container", () => {
		const value = { a: { b: 1 }, c: [{}, [1, 2]] };
		const ids = collectExpandableIds(value, "json");
		expect(ids).toEqual([
			"$",
			"$/k:a",
			"$/k:c",
			"$/k:c/i:0",
			"$/k:c/i:1",
		]);
	});

	test("respects maxDepth", () => {
		const value = { a: { b: { c: 1 } } };
		const ids = collectExpandableIds(value, "json", 1);
		expect(ids).toEqual(["$", "$/k:a"]);
	});

	test("returns empty list for scalar root", () => {
		expect(collectExpandableIds(42, "json")).toEqual([]);
	});
});
