import { describe, expect, mock, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Components enhance icons in effects. The server markup checks below do not
// need Obsidian's DOM implementation, so keep the test local and deterministic.
// Uses the shared superset stub: mocked-module state is shared across test
// files in one run, so every "obsidian" mock must expose the same exports.
void mock.module("obsidian", () => createObsidianMock());

import { createObsidianMock } from "./helpers/fakeObsidian";
import { createSourceEditorStub } from "./helpers/fakeSourceEditor";

void mock.module("../src/components/CodeMirrorSource", () => ({
	default: createSourceEditorStub(),
}));

const [
	{ default: Toolbar },
	{ default: TreePane },
	{ default: DiagnosticsPanel },
	{ default: ScalarEditor },
	{ default: PendingRootEditor },
	{ default: CodeMirrorSource },
] = await Promise.all([
	import("../src/components/Toolbar"),
	import("../src/components/TreePane"),
	import("../src/components/DiagnosticsPanel"),
	import("../src/components/ScalarEditor"),
	import("../src/components/PendingRootEditor"),
	import("../src/components/CodeMirrorSource"),
]);

const noOp = () => undefined;

describe("accessible component markup", () => {
	test("toolbar exposes modes, document tabs, search, and result updates", () => {
		const markup = renderToStaticMarkup(
			createElement(Toolbar, {
				mode: "split",
				canTree: true,
				dirty: false,
				canSave: true,
				parseOk: true,
				formatLabel: "YAML",
				canUndo: false,
				canRedo: false,
				searchQuery: "title",
				searchCount: 3,
				searchIndex: 1,
				documentCount: 2,
				activeDocIndex: 1,
				onActiveDocChange: noOp,
				onModeChange: noOp,
				onSearchChange: noOp,
				onSearchNext: noOp,
				onSearchPrev: noOp,
				onExpandAll: noOp,
				onCollapseAll: noOp,
				onUndo: noOp,
				onRedo: noOp,
				onSaveNow: noOp,
				onFormat: noOp,
				canFormat: true,
			}),
		);

		expect(markup).toContain('aria-label="Search keys, values, and paths"');
		expect(markup).toContain('aria-label="Previous search result"');
		expect(markup).toContain('aria-label="Next search result"');
		expect(markup).toContain('aria-live="polite"');
		expect(markup).toContain("2 of 3");
		expect(markup).toContain('aria-pressed="true"');
		expect(markup).toContain('role="tablist" aria-label="YAML documents"');
		expect(markup).toContain('role="tab"');
		expect(markup).toContain('aria-selected="true"');
	});

	test("tree actions are named, tabbable, and diagnostic severity is announced", () => {
		const node = {
			id: "$/k:settings",
			path: { format: "json" as const, segments: [{ type: "key" as const, key: "settings" }] },
			parentId: "root",
			depth: 1,
			kind: "object" as const,
			key: "settings",
			index: null,
			valueType: "object" as const,
			valuePreview: "{1}",
			childCount: 1,
			expandable: true,
		};
		const diagnostic = {
			id: "info-1",
			severity: "info" as const,
			source: "semantic" as const,
			message: "Optional value is missing",
		};
		const matchingNode = {
			...node,
			id: "$/k:match",
			path: { format: "json" as const, segments: [{ type: "key" as const, key: "match" }] },
			kind: "scalar" as const,
			key: "match",
			valueType: "string" as const,
			valuePreview: '"match"',
			childCount: 0,
			expandable: false,
		};
		const markup = renderToStaticMarkup(
			createElement(TreePane, {
				rows: [node, matchingNode],
				selectedId: node.id,
				expandedIds: new Set([node.id]),
				keyMatchIds: new Set<string>(),
				valueMatchIds: new Set<string>(),
				currentMatchId: matchingNode.id,
				diagnosticsByPathId: new Map([[node.id, [diagnostic]]]),
				showYamlAnchors: false,
				getValueAt: () => ({ enabled: true }),
				onSelect: noOp,
				onToggleExpand: noOp,
				onCommitValue: noOp,
				onCommitKey: noOp,
				onAddChild: noOp,
				onDelete: noOp,
				onDuplicate: noOp,
				onMoveUp: noOp,
				onMoveDown: noOp,
				onCopyPath: noOp,
				onConvertType: noOp,
				onKeyDown: noOp,
			}),
		);

		expect(markup).toContain('role="tree" aria-label="Data tree"');
		expect(markup).toMatch(/aria-activedescendant="data-editor-treeitem-[^"]+-\$\/k:settings" tabindex="0"/);
		expect(markup).toMatch(/id="data-editor-treeitem-[^"]+-\$\/k:settings"/);
		const currentMatchTag = markup.match(/<div id="data-editor-treeitem-[^"]+-\$\/k:match"[^>]*>/)?.[0] ?? "";
		expect(currentMatchTag).toContain('aria-current="true"');
		expect(currentMatchTag).not.toContain("aria-selected");
		expect(markup).toContain('aria-label="Add child"');
		expect(markup).toContain('aria-label="Convert type" aria-haspopup="menu" aria-expanded="false"');
		expect(markup).toContain('aria-label="Copy path"');
		expect(markup).toContain('aria-label="Edit key"');
		expect(markup).not.toContain('aria-label="Add child" tabindex="-1"');
		expect(markup).toContain('role="img" aria-label="info: Optional value is missing"');
	});

	test("diagnostics preserve native button semantics inside a list", () => {
		const markup = renderToStaticMarkup(
			createElement(DiagnosticsPanel, {
				diagnostics: [
					{
						id: "error-1",
						severity: "error",
						source: "parser",
						message: "Unexpected token",
						location: { offset: 0 },
					},
				],
				onSelect: noOp,
			}),
		);

		expect(markup).toContain('role="list" aria-label="Diagnostics"');
		expect(markup).toContain('<div role="listitem"><button type="button"');
		expect(markup).not.toContain('<button type="button" role="listitem"');
	});

	test("editing controls and source region have accessible names", () => {
		const scalarMarkup = renderToStaticMarkup(
			createElement(ScalarEditor, { valueType: "string", value: "name", onCommit: noOp, onCancel: noOp }),
		);
		const rootMarkup = renderToStaticMarkup(
			createElement(PendingRootEditor, { rootType: "object", onMaterialize: noOp, onCancel: noOp }),
		);
		const sourceMarkup = renderToStaticMarkup(
			createElement(CodeMirrorSource, {
				value: "{}",
				format: "json",
				indentString: "  ",
				lineWrapping: false,
				diagnostics: [],
				onChange: noOp,
				onUndo: noOp,
				onRedo: noOp,
			}),
		);

		expect(scalarMarkup).toContain('aria-label="Edit string value"');
		expect(rootMarkup).toContain('aria-label="First object key"');
		expect(sourceMarkup).toContain('role="region" aria-label="Source editor"');
	});
});
