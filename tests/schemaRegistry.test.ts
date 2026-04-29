import { describe, expect, test } from "bun:test";
import { buildSchemaRegistry, parseSchemaMappings } from "../src/schema/schemaRegistry";

describe("parseSchemaMappings", () => {
	test("returns [] for empty input", () => {
		expect(parseSchemaMappings("")).toEqual([]);
	});

	test("parses a simple pattern => path", () => {
		expect(parseSchemaMappings("data/*.json => schemas/data.json")).toEqual([
			{ pattern: "data/*.json", schemaPath: "schemas/data.json" },
		]);
	});

	test("strips comments and blank lines", () => {
		const raw = `
# comment
data/*.json => schemas/data.json

# another comment
config.yaml => schemas/config.json
`;
		expect(parseSchemaMappings(raw)).toEqual([
			{ pattern: "data/*.json", schemaPath: "schemas/data.json" },
			{ pattern: "config.yaml", schemaPath: "schemas/config.json" },
		]);
	});

	test("trims whitespace around pattern and path", () => {
		expect(parseSchemaMappings("  pattern  =>  path  ")).toEqual([
			{ pattern: "pattern", schemaPath: "path" },
		]);
	});

	test("ignores malformed lines without =>", () => {
		expect(parseSchemaMappings("not a mapping line\nfoo => bar")).toEqual([
			{ pattern: "foo", schemaPath: "bar" },
		]);
	});

	test("supports CRLF line endings", () => {
		expect(parseSchemaMappings("a=>b\r\nc=>d\r\n")).toEqual([
			{ pattern: "a", schemaPath: "b" },
			{ pattern: "c", schemaPath: "d" },
		]);
	});
});

describe("buildSchemaRegistry", () => {
	test("returns the first matching schemaPath", () => {
		const reg = buildSchemaRegistry([
			{ pattern: "data/*.json", schemaPath: "schemas/a.json" },
			{ pattern: "**/*.json", schemaPath: "schemas/default.json" },
		]);
		expect(reg.findSchemaPath("data/file.json")).toBe("schemas/a.json");
		expect(reg.findSchemaPath("other/file.json")).toBe("schemas/default.json");
	});

	test("returns null when no pattern matches", () => {
		const reg = buildSchemaRegistry([{ pattern: "*.yaml", schemaPath: "schemas/y.json" }]);
		expect(reg.findSchemaPath("file.json")).toBeNull();
	});

	test("empty mapping list returns null for everything", () => {
		const reg = buildSchemaRegistry([]);
		expect(reg.findSchemaPath("anything.json")).toBeNull();
	});
});
