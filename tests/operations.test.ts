import { describe, expect, test } from "bun:test";
import { convertScalarPreserving, emptyValueForType, type StructuredValueType } from "../src/model/operations";

describe("emptyValueForType", () => {
	const cases: Array<[StructuredValueType, unknown]> = [
		["string", ""],
		["number", 0],
		["boolean", false],
		["null", null],
		["object", {}],
		["array", []],
	];
	for (const [type, expected] of cases) {
		test(`returns the canonical empty for ${type}`, () => {
			expect(emptyValueForType(type)).toEqual(expected as never);
		});
	}

	test("returns a fresh object each call (no shared reference)", () => {
		const a = emptyValueForType("object") as Record<string, unknown>;
		const b = emptyValueForType("object") as Record<string, unknown>;
		a["x"] = 1;
		expect(b).toEqual({});
	});

	test("returns a fresh array each call (no shared reference)", () => {
		const a = emptyValueForType("array") as unknown[];
		const b = emptyValueForType("array") as unknown[];
		a.push(1);
		expect(b).toEqual([]);
	});
});

describe("scalar conversion fidelity", () => {
	test("flags conversions that change the original scalar on a round trip", () => {
		expect(convertScalarPreserving(42, "boolean")).toEqual({ value: true, lossy: true });
		expect(convertScalarPreserving("0012", "number")).toEqual({ value: 12, lossy: true });
		expect(convertScalarPreserving(" TRUE ", "boolean")).toEqual({ value: true, lossy: true });
		expect(convertScalarPreserving(-0, "string")).toEqual({ value: "-0", lossy: false });
		expect(convertScalarPreserving(1, "boolean")).toEqual({ value: true, lossy: false });
		expect(convertScalarPreserving(0, "boolean")).toEqual({ value: false, lossy: false });
		expect(convertScalarPreserving(null, "array")).toEqual({ value: [], lossy: false });
	});
});
