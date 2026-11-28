import { describe, expect, test } from "bun:test";
import {
	allExpandedIds,
	defaultExpandedIds,
	findSearchMatches,
	MAX_EXPAND_ALL_DEPTH,
	shouldGroupSourceEdit,
	SOURCE_EDIT_GROUP_MS,
	uniqueObjectKey,
} from "../src/app/treeState";
import { jsonAdapter } from "../src/adapters/jsonAdapter";
import { yamlAdapter } from "../src/adapters/yamlAdapter";
import { ROOT_ID } from "../src/model/path";
import type { TreeNode } from "../src/model/tree";

describe("tree session state", () => {
	test("expansion terminates for a recursive YAML alias value", () => {
		const value: { name: string; self?: unknown } = { name: "root" };
		value.self = value;

		const ids = defaultExpandedIds(value, "yaml", 100);

		expect(ids).toEqual(new Set([ROOT_ID, "$/k:self"]));
	});

	test("expand all terminates for a recursive YAML alias value", () => {
		const value: { child: { value: number }; self?: unknown } = { child: { value: 1 } };
		value.self = value;

		expect(allExpandedIds(value, "yaml")).toEqual(
			new Set([ROOT_ID, "$/k:child", "$/k:self"]),
		);
	});

	test("search trusts the Adapter projection and treats a YAML alias as a scalar", () => {
		const rows: TreeNode[] = [
			{
				id: ROOT_ID, path: { format: "yaml", segments: [] }, parentId: null, depth: 0,
				kind: "object", key: null, index: null, valueType: "object", valuePreview: "{1}",
				childCount: 1, expandable: true,
			},
			{
				id: "$/k:self", path: { format: "yaml", segments: [{ type: "key", key: "self" }] },
				parentId: ROOT_ID, depth: 1, kind: "scalar", key: "self", index: null,
				valueType: "string", valuePreview: "*root", childCount: 0, expandable: false,
			},
		];

		const result = findSearchMatches(rows, "*root");

		expect(result.orderedIds).toEqual(["$/k:self"]);
		expect(result.valueIds).toEqual(new Set(["$/k:self"]));
		expect(result.ancestors).toEqual(new Set([ROOT_ID]));
	});

	test("expand all is bounded for extremely deep data", () => {
		const root: Record<string, unknown> = {};
		let cursor = root;
		for (let depth = 0; depth < 20_000; depth += 1) {
			const child: Record<string, unknown> = {};
			cursor.child = child;
			cursor = child;
		}

		const ids = allExpandedIds(root, "json");

		expect(ids.size).toBeLessThanOrEqual(MAX_EXPAND_ALL_DEPTH + 2);
	});

	test("chooses the first available generated object key", () => {
		expect(uniqueObjectKey({ key: null, key2: null, key3: null }, "key")).toBe("key4");
	});

	describe("shouldGroupSourceEdit", () => {
		test("no previous edit starts a new transaction", () => {
			expect(shouldGroupSourceEdit(null, 1000)).toBe(false);
		});

		test("keystrokes inside the window join the burst", () => {
			expect(shouldGroupSourceEdit({ kind: "source", at: 1000 }, 1000)).toBe(true);
			expect(
				shouldGroupSourceEdit({ kind: "source", at: 1000 }, 1000 + SOURCE_EDIT_GROUP_MS - 1),
			).toBe(true);
		});

		test("the window boundary and expiry start a new transaction", () => {
			expect(
				shouldGroupSourceEdit({ kind: "source", at: 1000 }, 1000 + SOURCE_EDIT_GROUP_MS),
			).toBe(false);
			expect(
				shouldGroupSourceEdit({ kind: "source", at: 1000 }, 1000 + SOURCE_EDIT_GROUP_MS + 5000),
			).toBe(false);
		});

		test("structured edits break the chain even inside the window", () => {
			expect(shouldGroupSourceEdit({ kind: "structured", at: 1500 }, 1501)).toBe(false);
		});

		test("clock skew never groups", () => {
			expect(shouldGroupSourceEdit({ kind: "source", at: 2000 }, 1000)).toBe(false);
		});
	});
});

for (const adapter of [jsonAdapter, yamlAdapter]) {
	test(`${adapter.format} stops a search projection at the row limit`, () => {
		const parsed = adapter.parse('{"items":[1,2,3,4],"other":false}');
		const document = parsed.document!;
		const rows = adapter.buildTree(document, () => true, 4);
		expect(rows.map((row) => row.id)).toEqual(["$", "$/k:items", "$/k:items/i:0", "$/k:items/i:1"]);
		expect(adapter.buildTree(document, () => true, 0)).toHaveLength(0);
		expect(adapter.buildTree(document, (row) => row.depth < 1).map((row) => row.id))
			.toEqual(["$", "$/k:items", "$/k:other"]);
	});
}
