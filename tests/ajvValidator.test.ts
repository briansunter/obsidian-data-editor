import { afterEach, describe, expect, mock, test } from "bun:test";
import { clearSchemaCache, compileSchema, validateAgainstSchema } from "../src/schema/schemaValidator";

afterEach(() => {
	clearSchemaCache();
});

const personSchema = JSON.stringify({
	type: "object",
	required: ["name", "age"],
	properties: {
		name: { type: "string" },
		age: { type: "integer", minimum: 0 },
		role: { type: "string", enum: ["admin", "user"] },
	},
	additionalProperties: false,
});

describe("compileSchema", () => {
	test("returns a validator for valid schema text", () => {
		const v = compileSchema("schemas/person.json", personSchema);
		expect(v).not.toBeNull();
	});

	test("caches by path and exact text, returning the same validator on repeat", () => {
		const a = compileSchema("schemas/person.json", personSchema);
		const b = compileSchema("schemas/person.json", personSchema);
		expect(a).toBe(b);
	});

	test("recompiles when text changes", () => {
		const a = compileSchema("schemas/x.json", personSchema);
		const b = compileSchema("schemas/x.json", JSON.stringify({ type: "object" }));
		expect(a).not.toBe(b);
	});

	test("recompiles a changed schema with the same $id while old validators remain usable", () => {
		const oldSchema = JSON.stringify({
			$id: "https://example.test/schemas/reused-id.json",
			type: "object",
			properties: { value: { type: "string" } },
		});
		const newSchema = JSON.stringify({
			$id: "https://example.test/schemas/reused-id.json",
			type: "object",
			properties: { value: { type: "number" } },
		});

		const oldValidator = compileSchema("schemas/reused-id.json", oldSchema)!;
		const newValidator = compileSchema("schemas/reused-id.json", newSchema)!;

		expect(newValidator).not.toBe(oldValidator);
		expect(validateAgainstSchema(oldValidator, { value: "old" }, "json")).toEqual([]);
		expect(validateAgainstSchema(newValidator, { value: "old" }, "json")).toHaveLength(1);
		expect(compileSchema("schemas/reused-id.json", newSchema)).toBe(newValidator);
	});

	test("returns null on invalid JSON schema text", () => {
		const original = console.warn;
		console.warn = mock(() => {});
		try {
			const v = compileSchema("schemas/bad.json", "{not-json");
			expect(v).toBeNull();
		} finally {
			console.warn = original;
		}
	});
});

describe("validateAgainstSchema", () => {
	test("returns no diagnostics on valid data", () => {
		const v = compileSchema("schemas/person.json", personSchema)!;
		const diags = validateAgainstSchema(v, { name: "Alice", age: 10 }, "json");
		expect(diags).toEqual([]);
	});

	test("reports type mismatch with formatted message", () => {
		const v = compileSchema("schemas/person.json", personSchema)!;
		const diags = validateAgainstSchema(v, { name: 1, age: 10 }, "json");
		const msg = diags.map((d) => d.message).join("\n");
		expect(msg).toContain("Expected string");
	});

	test("reports missing required property", () => {
		const v = compileSchema("schemas/person.json", personSchema)!;
		const diags = validateAgainstSchema(v, { name: "x" }, "json");
		expect(diags.some((d) => d.message.includes('Missing required property "age"'))).toBe(true);
	});

	test("reports enum violation with allowed values", () => {
		const v = compileSchema("schemas/person.json", personSchema)!;
		const diags = validateAgainstSchema(v, { name: "x", age: 1, role: "manager" }, "json");
		const enumDiag = diags.find((d) => d.message.toLowerCase().includes("enum") || d.message.includes("admin"));
		expect(enumDiag).toBeDefined();
		expect(enumDiag?.message).toContain('"admin"');
		expect(enumDiag?.message).toContain('"user"');
	});

	test("converts the JSON pointer to a DataPath", () => {
		const v = compileSchema("schemas/person.json", personSchema)!;
		const diags = validateAgainstSchema(v, { name: 1, age: 10 }, "json");
		expect(diags[0]?.path?.format).toBe("json");
		expect(diags[0]?.path?.segments).toEqual([{ type: "key", key: "name" }]);
	});

	test("decodes JSON pointer ~0 / ~1 escapes", () => {
		const schema = JSON.stringify({
			type: "object",
			properties: {
				"a/b~c": { type: "string" },
			},
			required: ["a/b~c"],
		});
		const v = compileSchema("schemas/escape.json", schema)!;
		const diags = validateAgainstSchema(v, { "a/b~c": 5 }, "json");
		expect(diags[0]?.path?.segments).toEqual([{ type: "key", key: "a/b~c" }]);
	});

	test("array index pointers become index segments", () => {
		const schema = JSON.stringify({
			type: "array",
			items: { type: "string" },
		});
		const v = compileSchema("schemas/arr.json", schema)!;
		const diags = validateAgainstSchema(v, ["ok", 5], "json");
		expect(diags[0]?.path?.segments).toEqual([{ type: "index", index: 1 }]);
	});

	test("keeps numeric object keys as key segments", () => {
		const schema = JSON.stringify({
			type: "object",
			properties: {
				"0": { type: "string" },
			},
		});
		const v = compileSchema("schemas/numeric-key.json", schema)!;
		const diags = validateAgainstSchema(v, { 0: 5 }, "json");
		expect(diags[0]?.path?.segments).toEqual([{ type: "key", key: "0" }]);
	});

	test("maps RFC 6901 slash to an empty-string key rather than the root", () => {
		const schema = JSON.stringify({
			type: "object",
			properties: {
				"": { type: "string" },
			},
		});
		const v = compileSchema("schemas/empty-key.json", schema)!;
		const diags = validateAgainstSchema(v, { "": 5 }, "json");
		expect(diags[0]?.path?.segments).toEqual([{ type: "key", key: "" }]);
	});

	test("uses the format passed for the diagnostic path", () => {
		const v = compileSchema("schemas/person.json", personSchema)!;
		const diags = validateAgainstSchema(v, { name: 1, age: 1 }, "yaml");
		expect(diags[0]?.path?.format).toBe("yaml");
	});

	test("clearSchemaCache forces recompilation", () => {
		const a = compileSchema("schemas/person.json", personSchema);
		clearSchemaCache();
		const b = compileSchema("schemas/person.json", personSchema);
		expect(a).not.toBe(b);
	});

	test("reports validator exceptions instead of crashing on recursive data", () => {
		const recursiveSchema = JSON.stringify({
			$id: "https://example.test/recursive-node.json",
			type: "object",
			properties: {
				self: { $ref: "https://example.test/recursive-node.json" },
			},
		});
		const validator = compileSchema("schemas/recursive-node.json", recursiveSchema)!;
		const value: { self?: unknown } = {};
		value.self = value;

		const diagnostics = validateAgainstSchema(validator, value, "yaml");

		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0]).toMatchObject({
			severity: "error",
			source: "schema",
			path: { format: "yaml", segments: [] },
		});
		expect(diagnostics[0]?.message).toContain("Schema validation failed");
	});
});

test("unexpected properties point to the exact child inside an array", () => {
	const schema = { type: "array", items: { type: "object", additionalProperties: false } };
	const validator = compileSchema("schema.json", JSON.stringify(schema))!;
	const [extra] = validateAgainstSchema(validator, [{ "a/b": 3 }], "yaml");
	expect(extra?.message).toBe('Unexpected property "a/b"');
	expect(extra?.path?.segments).toEqual([{ type: "index", index: 0 }, { type: "key", key: "a/b" }]);
});
