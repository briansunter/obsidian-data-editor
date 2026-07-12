import { describe, expect, test } from "bun:test";
import {
	ExternalFileConflictError,
	resolveFileSave,
} from "../src/view/fileConflict";

describe("resolveFileSave", () => {
	test("writes when disk still matches the session baseline", () => {
		expect(resolveFileSave("original", "original", "local edit")).toBe("write");
	});

	test("skips a redundant write when disk already has the requested text", () => {
		expect(resolveFileSave("original", "local edit", "local edit")).toBe("already-current");
	});

	test("refuses to overwrite an external edit", () => {
		expect(() => resolveFileSave("original", "external edit", "local edit")).toThrow(
			ExternalFileConflictError,
		);
		expect(() => resolveFileSave("original", "external edit", "local edit")).toThrow(
			"changed outside Data Editor",
		);
	});
});
