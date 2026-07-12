import { describe, expect, test } from "bun:test";
import { globToRegex } from "../src/schema/glob";

describe("globToRegex", () => {
	test("'*' matches characters within a path segment but not slashes", () => {
		const matcher = globToRegex("data/*.json");
		expect(matcher.test("data/file.json")).toBe(true);
		expect(matcher.test("data/sub/file.json")).toBe(false);
	});

	test("'**' matches any characters including slashes", () => {
		const matcher = globToRegex("**.yaml");
		expect(matcher.test("a.yaml")).toBe(true);
		expect(matcher.test("a/b/c.yaml")).toBe(true);
	});

	test("'**/' matches zero or more directories", () => {
		const matcher = globToRegex("**/*.yaml");
		expect(matcher.test("a.yaml")).toBe(true);
		expect(matcher.test("a/b.yaml")).toBe(true);
		expect(matcher.test("a/b/c.yaml")).toBe(true);
	});

	test("escapes regex metacharacters in literal text", () => {
		const matcher = globToRegex("a+b.json");
		expect(matcher.test("a+b.json")).toBe(true);
		expect(matcher.test("aXb.json")).toBe(false);
	});

	test("'?' is a literal character", () => {
		const matcher = globToRegex("file?.txt");
		expect(matcher.test("file?.txt")).toBe(true);
		expect(matcher.test("file1.txt")).toBe(false);
	});

	test("does not use a placeholder that collides with literal text", () => {
		const matcher = globToRegex("__DBLSTAR__.json");
		expect(matcher.test("__DBLSTAR__.json")).toBe(true);
		expect(matcher.test("anything.json")).toBe(false);
	});

	test("treats encoded-looking wildcard text as literal", () => {
		const matcher = globToRegex("encoded-%2A-%2F.json");
		expect(matcher.test("encoded-%2A-%2F.json")).toBe(true);
		expect(matcher.test("encoded-anything-file.json")).toBe(false);
	});

	test("anchors match the entire string", () => {
		const matcher = globToRegex("config.json");
		expect(matcher.test("config.json")).toBe(true);
		expect(matcher.test("my/config.json")).toBe(false);
		expect(matcher.test("config.jsonx")).toBe(false);
		expect(matcher.test("config.json\n")).toBe(false);
	});

	test("handles large overlapping globstars without catastrophic backtracking", () => {
		const matcher = globToRegex(`${"**a".repeat(48)}b`);
		const longPrefix = "a".repeat(1_024);
		expect(matcher.test(longPrefix)).toBe(false);
		expect(matcher.test(`${longPrefix}b`)).toBe(true);
	});

	test("preserves mixed literal, segment-star, globstar, and directory-globstar semantics", () => {
		const cases: Array<[pattern: string, value: string, expected: boolean]> = [
			["", "", true],
			["", "x", false],
			["*", "", true],
			["*", "a/b", false],
			["**", "a/b", true],
			["a*b", "a/x/b", false],
			["a**b", "a/x/b", true],
			["foo/**/bar", "foo/bar", true],
			["foo/**/bar", "foo/a/b/bar", true],
			["foo/**/bar", "foo//bar", false],
			["**/", "", true],
			["**/", "a/b/", true],
			["**/", "a/b", false],
			["**/?.json", "?.json", true],
			["**/?.json", "nested/x.json", false],
		];

		for (const [pattern, value, expected] of cases) {
			expect(globToRegex(pattern).test(value)).toBe(expected);
		}
	});
});
