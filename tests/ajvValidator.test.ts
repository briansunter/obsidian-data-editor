import { afterEach, describe, expect, mock, test } from "bun:test";
import { clearSchemaCache, compileSchema, validateAgainstSchema } from "../src/schema/ajvValidator";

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

	test("caches by path+text, returning the same validator on repeat", () => {
		const a = compileSchema("schemas/person.json", personSchema);
		const b = compileSchema("schemas/person.json", personSchema);
		expect(a).toBe(b);
	});

	test("recompiles when text changes", () => {
		const a = compileSchema("schemas/x.json", personSchema);
		const b = compileSchema("schemas/x.json", JSON.stringify({ type: "object" }));
		expect(a).not.toBe(b);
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
});
