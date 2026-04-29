import { describe, expect, test } from "bun:test";
import { emptyValueForType, type StructuredValueType } from "../src/model/operations";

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
