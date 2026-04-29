import { useEffect, useRef } from "react";
import { EditorState } from "@codemirror/state";
import {
	EditorView,
	keymap,
	lineNumbers,
	highlightActiveLine,
	highlightActiveLineGutter,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import {
	bracketMatching,
	defaultHighlightStyle,
	foldGutter,
	foldKeymap,
	indentOnInput,
	syntaxHighlighting,
} from "@codemirror/language";
import { json } from "@codemirror/lang-json";
import { yaml } from "@codemirror/lang-yaml";
import type { DataFormat } from "../view/viewTypes";

interface CodeMirrorSourceProps {
	value: string;
	format: DataFormat;
	onChange: (next: string) => void;
}

export default function CodeMirrorSource({ value, format, onChange }: CodeMirrorSourceProps) {
	const containerRef = useRef<HTMLDivElement>(null);
	const viewRef = useRef<EditorView | null>(null);
	const onChangeRef = useRef(onChange);
	onChangeRef.current = onChange;

	useEffect(() => {
		const container = containerRef.current;
		if (!container) return;

		const language = format === "json" ? json() : yaml();
		const updateListener = EditorView.updateListener.of((update) => {
			if (update.docChanged) {
				onChangeRef.current(update.state.doc.toString());
			}
		});

		const view = new EditorView({
			state: EditorState.create({
				doc: value,
				extensions: [
					lineNumbers(),
					highlightActiveLineGutter(),
					highlightActiveLine(),
					history(),
					foldGutter(),
					indentOnInput(),
					bracketMatching(),
					syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
					keymap.of([...defaultKeymap, ...historyKeymap, ...foldKeymap]),
					language,
					updateListener,
					EditorView.theme({
						"&": { height: "100%", fontSize: "13px" },
						".cm-scroller": { fontFamily: "var(--font-monospace)" },
						".cm-content": { padding: "8px 0" },
						".cm-gutters": {
							backgroundColor: "var(--background-secondary)",
							borderRight: "1px solid var(--background-modifier-border)",
							color: "var(--text-muted)",
						},
					}),
				],
			}),
			parent: container,
		});
		viewRef.current = view;

		return () => {
			view.destroy();
			viewRef.current = null;
		};
	}, [format]);

	useEffect(() => {
		const view = viewRef.current;
		if (!view) return;
		const current = view.state.doc.toString();
		if (current === value) return;
		view.dispatch({ changes: { from: 0, to: current.length, insert: value } });
	}, [value]);

	return <div ref={containerRef} className="data-editor-codemirror" />;
}
