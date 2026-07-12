import { describe, expect, test } from "bun:test";
import { EditorState } from "@codemirror/state";
import { locationToOffset } from "../src/components/CodeMirrorSource";

describe("source diagnostic locations", () => {
	test("prefers and clamps an exact source offset", () => {
		const doc = EditorState.create({ doc: "one\ntwo" }).doc;
		expect(locationToOffset({ offset: 5, line: 1, column: 1 }, doc)).toBe(5);
		expect(locationToOffset({ offset: 500 }, doc)).toBe(doc.length);
	});

	test("converts one-based line and column coordinates", () => {
		const doc = EditorState.create({ doc: "one\ntwo" }).doc;
		expect(locationToOffset({ line: 2, column: 2 }, doc)).toBe(5);
		expect(locationToOffset({ line: 99, column: 99 }, doc)).toBe(doc.length);
	});

	test("returns undefined without a usable location", () => {
		const doc = EditorState.create({ doc: "text" }).doc;
		expect(locationToOffset({}, doc)).toBeUndefined();
		expect(locationToOffset(undefined, doc)).toBeUndefined();
	});
});
