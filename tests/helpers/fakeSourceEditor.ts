import { createElement, type ChangeEvent, type KeyboardEvent } from "react";

/**
 * Shared CodeMirrorSource double for tests. Bun shares mocked-module state
 * across test files in one run, so every file mocking this module must use
 * the same factory: whichever registration resolves first serves all files.
 *
 * The double is an honest textarea stand-in: it renders the same
 * accessible region, binds its content to `value`/`onChange`, and routes
 * Mod-Z / Mod-Shift-Z / Mod-Y to the session-owned `onUndo`/`onRedo`
 * callbacks — the exact contract the real editor keeps. Only CodeMirror's
 * internals (tokenizing, measuring) are absent, which need a real browser.
 */

interface StubSourceEditorProps {
	value: string;
	onChange: (next: string) => void;
	onUndo: () => void;
	onRedo: () => void;
	// Accepted and ignored so call sites keep the real prop shape.
	format?: string;
	indentString?: string;
	lineWrapping?: boolean;
	diagnostics?: unknown[];
	revealRequest?: unknown;
}

export function createSourceEditorStub() {
	return function StubSourceEditor(props: StubSourceEditorProps) {
		const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
			const mod = e.metaKey || e.ctrlKey;
			const key = e.key.toLowerCase();
			if (mod && key === "z" && !e.shiftKey) {
				e.preventDefault();
				props.onUndo();
			} else if ((mod && key === "y") || (mod && e.shiftKey && key === "z")) {
				e.preventDefault();
				props.onRedo();
			}
		};
		const handleChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
			props.onChange(e.target.value);
		};
		return createElement(
			"div",
			{ role: "region", "aria-label": "Source editor" },
			createElement("textarea", {
				className: "data-editor-source-double",
				"aria-label": "Source editor",
				value: props.value,
				onChange: handleChange,
				onKeyDown: handleKeyDown,
			}),
		);
	};
}
