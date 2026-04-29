import { describe, expect, test } from "bun:test";
import { globToRegex } from "../src/schema/glob";

describe("globToRegex", () => {
	test("'*' matches characters within a path segment but not slashes", () => {
		const re = globToRegex("data/*.json");
		expect(re.test("data/file.json")).toBe(true);
		expect(re.test("data/sub/file.json")).toBe(false);
	});

	test("'**' matches any characters including slashes", () => {
		const re = globToRegex("**.yaml");
		expect(re.test("a.yaml")).toBe(true);
		expect(re.test("a/b/c.yaml")).toBe(true);
	});

	test("'**/' requires the slash and only matches nested paths", () => {
		const re = globToRegex("**/*.yaml");
		// '**' is naive: it expands to '.*' so '**/' literally requires a '/' character.
		expect(re.test("a.yaml")).toBe(false);
		expect(re.test("a/b.yaml")).toBe(true);
		expect(re.test("a/b/c.yaml")).toBe(true);
	});

	test("escapes regex metacharacters in literal text", () => {
		const re = globToRegex("a+b.json");
		expect(re.test("a+b.json")).toBe(true);
		expect(re.test("aXb.json")).toBe(false);
	});

	test("'?' matches a single character", () => {
		const re = globToRegex("file?.txt");
		expect(re.test("file1.txt")).toBe(true);
		expect(re.test("file12.txt")).toBe(false);
	});

	test("anchors match the entire string", () => {
		const re = globToRegex("config.json");
		expect(re.test("config.json")).toBe(true);
		expect(re.test("my/config.json")).toBe(false);
		expect(re.test("config.jsonx")).toBe(false);
	});
});
