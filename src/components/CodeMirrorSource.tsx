import { useEffect, useRef } from "react";
import { Annotation, Compartment, EditorState } from "@codemirror/state";
import {
	EditorView,
	crosshairCursor,
	dropCursor,
	highlightActiveLine,
	highlightActiveLineGutter,
	keymap,
	lineNumbers,
	rectangularSelection,
} from "@codemirror/view";
import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import {
	HighlightStyle,
	bracketMatching,
	defaultHighlightStyle,
	foldGutter,
	foldKeymap,
	indentOnInput,
	indentUnit,
	syntaxHighlighting,
} from "@codemirror/language";
import {
	autocompletion,
	closeBrackets,
	closeBracketsKeymap,
	completionKeymap,
} from "@codemirror/autocomplete";
import {
	highlightSelectionMatches,
	search,
	searchKeymap,
} from "@codemirror/search";
import { lintGutter, linter, type Diagnostic } from "@codemirror/lint";
import { tags as t } from "@lezer/highlight";
import { json } from "@codemirror/lang-json";
import { yaml } from "@codemirror/lang-yaml";
import type { DataFormat } from "../view/viewTypes";
import type { NodeDiagnostic } from "../model/diagnostics";
import { routeNativeHistoryInput } from "./sourceHistoryBridge";

interface CodeMirrorSourceProps {
	value: string;
	format: DataFormat;
	indentString: string;
	lineWrapping: boolean;
	diagnostics: NodeDiagnostic[];
	onChange: (next: string) => void;
	/** Session-owned undo/redo: the source editor keeps no separate
	 * history, so Mod-Z / Mod-Shift-Z act on the single shared stack. */
	onUndo: () => void;
	onRedo: () => void;
	revealRequest?: {
		id: number;
		location: NonNullable<NodeDiagnostic["location"]>;
	} | null;
}

const parentSync = Annotation.define<boolean>();

// HighlightStyle bound to Obsidian theme variables so source-mode tokens
// follow the user's theme. Lezer matches tags by exact identity, so
// definition(propertyName) needs its own entry alongside propertyName.
const obsidianHighlightStyle = HighlightStyle.define([
	{ tag: t.propertyName, color: "var(--text-accent)" },
	{ tag: t.definition(t.propertyName), color: "var(--text-accent)" },
	{ tag: t.string, color: "var(--color-green)" },
	{ tag: t.special(t.string), color: "var(--color-green)" },
	{ tag: t.content, color: "var(--text-normal)" },
	{ tag: t.number, color: "var(--color-blue)" },
	{ tag: [t.bool, t.null, t.keyword], color: "var(--color-purple)" },
	{ tag: t.lineComment, color: "var(--text-muted)", fontStyle: "italic" },
	{ tag: t.labelName, color: "var(--color-orange)" },
	{ tag: t.typeName, color: "var(--color-yellow)" },
	{ tag: t.attributeValue, color: "var(--text-normal)" },
	{
		tag: [t.separator, t.punctuation, t.squareBracket, t.brace],
		color: "var(--text-muted)",
	},
	{ tag: t.meta, color: "var(--text-faint)" },
]);

import { locationToOffset } from "../model/sourceLocation";

function makeLinter(diagnostics: NodeDiagnostic[]) {
	return linter((view) => {
		const doc = view.state.doc;
		const out: Diagnostic[] = [];
		for (const d of diagnostics) {
			const from = locationToOffset(d.location, doc);
			if (from === undefined) continue;
			const to = Math.min(doc.length, from + 1);
			out.push({
				from,
				to,
				severity: d.severity === "warning" ? "warning" : "error",
				message: d.message,
				source: d.source,
			});
		}
		return out;
	});
}

export default function CodeMirrorSource({
	value,
	format,
	indentString,
	lineWrapping,
	diagnostics,
	onChange,
	onUndo,
	onRedo,
	revealRequest,
}: CodeMirrorSourceProps) {
	const containerRef = useRef<HTMLDivElement>(null);
	const viewRef = useRef<EditorView | null>(null);
	const onChangeRef = useRef(onChange);
	onChangeRef.current = onChange;
	const onUndoRef = useRef(onUndo);
	onUndoRef.current = onUndo;
	const onRedoRef = useRef(onRedo);
	onRedoRef.current = onRedo;

	const indentCompartment = useRef(new Compartment());
	const wrapCompartment = useRef(new Compartment());
	const linterCompartment = useRef(new Compartment());

	useEffect(() => {
		const container = containerRef.current;
		if (!container) return;

		const language = format === "json" ? json() : yaml();
		const updateListener = EditorView.updateListener.of((update) => {
			const cameFromParent = update.transactions.some(
				(transaction) => transaction.annotation(parentSync) === true,
			);
			if (update.docChanged && !cameFromParent) {
				onChangeRef.current(update.state.doc.toString());
			}
		});
		// Native undo/redo bridge: CodeMirror's own history owns a
		// beforeinput handler for historyUndo/historyRedo. With the history
		// extension removed in favor of the single session-owned stack,
		// browser/host native undo events are routed to the same app
		// callbacks as Mod-Z instead of falling back to default handling.
		const nativeHistoryBridge = EditorView.domEventHandlers({
			beforeinput: (event) => {
				const handled = routeNativeHistoryInput(
					event.inputType,
					() => onUndoRef.current(),
					() => onRedoRef.current(),
				);
				if (handled) event.preventDefault();
				return handled;
			},
		});

		const view = new EditorView({
			state: EditorState.create({
				doc: value,
					extensions: [
					EditorView.contentAttributes.of({
						"aria-label": "Source editor",
						"aria-multiline": "true",
					}),
					lineNumbers(),
					highlightActiveLineGutter(),
					highlightActiveLine(),
					foldGutter(),
					dropCursor(),
					EditorState.allowMultipleSelections.of(true),
					rectangularSelection(),
					crosshairCursor(),
					indentOnInput(),
					bracketMatching(),
					closeBrackets(),
					autocompletion(),
					highlightSelectionMatches(),
					search({ top: true }),
					lintGutter(),
					linterCompartment.current.of(makeLinter(diagnostics)),
					indentCompartment.current.of(indentUnit.of(indentString)),
					wrapCompartment.current.of(
						lineWrapping ? EditorView.lineWrapping : [],
					),
					syntaxHighlighting(obsidianHighlightStyle),
					syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
					keymap.of([
						{
							key: "Mod-z",
							run: () => {
								onUndoRef.current();
								return true;
							},
						},
						{
							key: "Mod-Shift-z",
							run: () => {
								onRedoRef.current();
								return true;
							},
						},
						{
							key: "Mod-y",
							run: () => {
								onRedoRef.current();
								return true;
							},
						},
						indentWithTab,
						...closeBracketsKeymap,
						...searchKeymap,
						...completionKeymap,
						...defaultKeymap,
						...foldKeymap,
					]),
					language,
					updateListener,
					nativeHistoryBridge,
					EditorView.theme({
						"&": { height: "100%", fontSize: "13px" },
						".cm-scroller": { fontFamily: "var(--font-monospace)" },
						".cm-content": { padding: "8px 0", caretColor: "var(--text-normal)" },
						".cm-cursor, .cm-dropCursor": {
							borderLeftColor: "var(--text-normal)",
						},
						".cm-gutters": {
							backgroundColor: "var(--background-secondary)",
							borderRight: "1px solid var(--background-modifier-border)",
							color: "var(--text-muted)",
						},
						".cm-activeLine": {
							backgroundColor:
								"rgba(var(--interactive-accent-rgb, 62, 137, 255), 0.06)",
						},
						".cm-activeLineGutter": {
							backgroundColor: "var(--background-modifier-hover)",
							color: "var(--text-normal)",
						},
						".cm-foldPlaceholder": {
							backgroundColor: "var(--background-modifier-border)",
							color: "var(--text-muted)",
							border: "none",
							padding: "0 4px",
							borderRadius: "3px",
						},
						"&.cm-focused .cm-selectionBackground, .cm-selectionBackground": {
							backgroundColor:
								"rgba(var(--interactive-accent-rgb, 62, 137, 255), 0.28)",
						},
						".cm-matchingBracket, &.cm-focused .cm-matchingBracket": {
							backgroundColor:
								"rgba(var(--interactive-accent-rgb, 62, 137, 255), 0.18)",
							outline: "1px solid var(--interactive-accent)",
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
		view.dispatch({
			changes: { from: 0, to: current.length, insert: value },
			selection: {
				anchor: Math.min(view.state.selection.main.anchor, value.length),
				head: Math.min(view.state.selection.main.head, value.length),
			},
			annotations: [parentSync.of(true)],
		});
	}, [value]);

	useEffect(() => {
		const view = viewRef.current;
		if (!view) return;
		view.dispatch({
			effects: indentCompartment.current.reconfigure(
				indentUnit.of(indentString),
			),
		});
	}, [indentString]);

	useEffect(() => {
		const view = viewRef.current;
		if (!view) return;
		view.dispatch({
			effects: wrapCompartment.current.reconfigure(
				lineWrapping ? EditorView.lineWrapping : [],
			),
		});
	}, [lineWrapping]);

	useEffect(() => {
		const view = viewRef.current;
		if (!view) return;
		view.dispatch({
			effects: linterCompartment.current.reconfigure(makeLinter(diagnostics)),
		});
	}, [diagnostics]);

	useEffect(() => {
		const view = viewRef.current;
		if (!view || !revealRequest) return;
		const offset = locationToOffset(revealRequest.location, view.state.doc);
		if (offset === undefined) return;
		view.dispatch({
			selection: { anchor: offset },
			effects: EditorView.scrollIntoView(offset, { y: "center" }),
		});
		view.focus();
	}, [revealRequest]);

	return <div ref={containerRef} className="data-editor-codemirror" role="region" aria-label="Source editor" />;
}
