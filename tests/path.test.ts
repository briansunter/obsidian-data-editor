import { describe, expect, test } from "bun:test";
import {
	ROOT_ID,
	isAncestorOf,
	pathAppend,
	pathEquals,
	pathLast,
	pathParent,
	pathRoot,
	pathToCanonicalId,
	pathToDotPath,
	pathToJsonPointer,
	type DataPath,
} from "../src/model/path";

const json = (segments: DataPath["segments"]): DataPath => ({ format: "json", segments });
const yaml = (segments: DataPath["segments"]): DataPath => ({ format: "yaml", segments });

describe("pathRoot / pathAppend / pathParent / pathLast", () => {
	test("pathRoot returns empty segments with format", () => {
		expect(pathRoot("json")).toEqual({ format: "json", segments: [] });
		expect(pathRoot("yaml")).toEqual({ format: "yaml", segments: [] });
	});

	test("pathAppend produces a new path and does not mutate input", () => {
		const root = pathRoot("json");
		const appended = pathAppend(root, { type: "key", key: "a" });
		expect(appended.segments).toEqual([{ type: "key", key: "a" }]);
		expect(root.segments).toEqual([]);
	});

	test("pathAppend preserves the format", () => {
		const yamlPath = pathRoot("yaml");
		const appended = pathAppend(yamlPath, { type: "index", index: 3 });
		expect(appended.format).toBe("yaml");
	});

	test("pathParent returns null for root", () => {
		expect(pathParent(pathRoot("json"))).toBeNull();
	});

	test("pathParent drops the last segment", () => {
		const path = json([
			{ type: "key", key: "a" },
			{ type: "index", index: 0 },
		]);
		const parent = pathParent(path);
		expect(parent?.segments).toEqual([{ type: "key", key: "a" }]);
	});

	test("pathLast returns null for root", () => {
		expect(pathLast(pathRoot("json"))).toBeNull();
	});

	test("pathLast returns the trailing segment", () => {
		const path = json([
			{ type: "key", key: "a" },
			{ type: "index", index: 5 },
		]);
		expect(pathLast(path)).toEqual({ type: "index", index: 5 });
	});
});

describe("pathEquals", () => {
	test("matches identical paths", () => {
		const a = json([{ type: "key", key: "x" }]);
		const b = json([{ type: "key", key: "x" }]);
		expect(pathEquals(a, b)).toBe(true);
	});

	test("differs by format", () => {
		expect(pathEquals(json([]), yaml([]))).toBe(false);
	});

	test("differs by length", () => {
		const a = json([{ type: "key", key: "x" }]);
		const b = json([
			{ type: "key", key: "x" },
			{ type: "key", key: "y" },
		]);
		expect(pathEquals(a, b)).toBe(false);
	});

	test("differs by segment type", () => {
		const a = json([{ type: "key", key: "0" }]);
		const b = json([{ type: "index", index: 0 }]);
		expect(pathEquals(a, b)).toBe(false);
	});

	test("differs by key value", () => {
		expect(pathEquals(json([{ type: "key", key: "a" }]), json([{ type: "key", key: "b" }]))).toBe(false);
	});

	test("differs by index value", () => {
		expect(pathEquals(json([{ type: "index", index: 0 }]), json([{ type: "index", index: 1 }]))).toBe(false);
	});

	test("matches document segments", () => {
		expect(pathEquals(yaml([{ type: "document", index: 1 }]), yaml([{ type: "document", index: 1 }]))).toBe(true);
		expect(pathEquals(yaml([{ type: "document", index: 0 }]), yaml([{ type: "document", index: 1 }]))).toBe(false);
	});
});

describe("pathToCanonicalId", () => {
	test("root path is the root sentinel", () => {
		expect(pathToCanonicalId(pathRoot("json"))).toBe(ROOT_ID);
	});

	test("encodes key, index, and document segments distinctly", () => {
		const path = yaml([
			{ type: "document", index: 2 },
			{ type: "key", key: "x" },
			{ type: "index", index: 7 },
		]);
		expect(pathToCanonicalId(path)).toBe("$/d:2/k:x/i:7");
	});

	test("URL-encodes key segments to avoid collision with separators", () => {
		const a = pathToCanonicalId(json([{ type: "key", key: "a/k:b" }]));
		const b = pathToCanonicalId(
			json([
				{ type: "key", key: "a" },
				{ type: "key", key: "b" },
			]),
		);
		expect(a).not.toBe(b);
		expect(a).toBe("$/k:a%2Fk%3Ab");
	});

	test("encodes spaces and unicode in keys", () => {
		const id = pathToCanonicalId(json([{ type: "key", key: "hello world" }]));
		expect(id).toBe("$/k:hello%20world");
	});

	test("encodes separators and percent signs without collisions", () => {
		const keyId = pathToCanonicalId(json([{ type: "key", key: "a/k:b%2Fc" }]));
		const nestedId = pathToCanonicalId(
			json([
				{ type: "key", key: "a" },
				{ type: "key", key: "k:b%2Fc" },
			]),
		);
		expect(keyId).toBe("$/k:a%2Fk%3Ab%252Fc");
		expect(keyId).not.toBe(nestedId);
	});

	test("encodes lone surrogates without throwing", () => {
		const high = pathToCanonicalId(json([{ type: "key", key: "\ud800" }]));
		const low = pathToCanonicalId(json([{ type: "key", key: "\udc00" }]));
		expect(high).toBe("$/k:%ED%A0%80");
		expect(low).toBe("$/k:%ED%B0%80");
		expect(high).not.toBe(low);
	});

	test("distinguishes lone surrogates from the replacement character", () => {
		const high = pathToCanonicalId(json([{ type: "key", key: "\ud800" }]));
		const low = pathToCanonicalId(json([{ type: "key", key: "\udc00" }]));
		const replacement = pathToCanonicalId(json([{ type: "key", key: "\ufffd" }]));
		expect(replacement).toBe("$/k:%EF%BF%BD");
		expect(high).not.toBe(replacement);
		expect(low).not.toBe(replacement);
	});

	test("is deterministic for repeated keys", () => {
		const path = json([{ type: "key", key: "prefix\ud800/suffix%" }]);
		expect(pathToCanonicalId(path)).toBe(pathToCanonicalId(path));
	});
});

describe("pathToJsonPointer", () => {
	test("root is empty pointer", () => {
		expect(pathToJsonPointer(pathRoot("json"))).toBe("");
	});

	test("encodes ~ and / per RFC6901", () => {
		const path = json([{ type: "key", key: "a/b~c" }]);
		expect(pathToJsonPointer(path)).toBe("/a~1b~0c");
	});

	test("indices become numeric tokens", () => {
		const path = json([
			{ type: "key", key: "items" },
			{ type: "index", index: 3 },
		]);
		expect(pathToJsonPointer(path)).toBe("/items/3");
	});

	test("ignores document segments (not part of JSON Pointer)", () => {
		const path = yaml([
			{ type: "document", index: 1 },
			{ type: "key", key: "name" },
		]);
		expect(pathToJsonPointer(path)).toBe("/name");
	});
});

describe("pathToDotPath", () => {
	test("root is the $ sentinel", () => {
		expect(pathToDotPath(pathRoot("json"))).toBe("$");
	});

	test("safe identifier keys join with .", () => {
		const path = json([
			{ type: "key", key: "a" },
			{ type: "key", key: "b1" },
		]);
		expect(pathToDotPath(path)).toBe("a.b1");
	});

	test("non-identifier keys are bracket-quoted", () => {
		const path = json([{ type: "key", key: "a-b" }]);
		expect(pathToDotPath(path)).toBe('["a-b"]');
	});

	test("array indices use bracket notation", () => {
		const path = json([
			{ type: "key", key: "list" },
			{ type: "index", index: 2 },
		]);
		expect(pathToDotPath(path)).toBe("list[2]");
	});

	test("document segments use [doc:N]", () => {
		const path = yaml([
			{ type: "document", index: 0 },
			{ type: "key", key: "k" },
		]);
		expect(pathToDotPath(path)).toBe("[doc:0].k");
	});

	test("keys starting with digit use bracket notation", () => {
		const path = json([{ type: "key", key: "0bad" }]);
		expect(pathToDotPath(path)).toBe('["0bad"]');
	});
});

describe("isAncestorOf", () => {
	test("root is ancestor of any non-root same-format path", () => {
		expect(isAncestorOf(pathRoot("json"), json([{ type: "key", key: "a" }]))).toBe(true);
	});

	test("not ancestor across formats", () => {
		expect(isAncestorOf(pathRoot("json"), yaml([{ type: "key", key: "a" }]))).toBe(false);
	});

	test("equal paths are not ancestors", () => {
		const p = json([{ type: "key", key: "a" }]);
		expect(isAncestorOf(p, p)).toBe(false);
	});

	test("non-prefix paths are not ancestors", () => {
		const a = json([{ type: "key", key: "a" }]);
		const b = json([{ type: "key", key: "b" }]);
		expect(isAncestorOf(a, b)).toBe(false);
	});

	test("prefix paths are ancestors", () => {
		const ancestor = json([{ type: "key", key: "a" }]);
		const descendant = json([
			{ type: "key", key: "a" },
			{ type: "index", index: 0 },
		]);
		expect(isAncestorOf(ancestor, descendant)).toBe(true);
	});

	test("ancestor longer than descendant returns false", () => {
		const ancestor = json([
			{ type: "key", key: "a" },
			{ type: "key", key: "b" },
		]);
		const descendant = json([{ type: "key", key: "a" }]);
		expect(isAncestorOf(ancestor, descendant)).toBe(false);
	});
});
