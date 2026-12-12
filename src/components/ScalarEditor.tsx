import { useEffect, useId, useRef, useState, type KeyboardEvent, type Ref } from "react";
import type { ValueType } from "../model/tree";
import { parseLosslessNumber } from "../model/numericFidelity";

interface ScalarEditorProps {
	valueType: ValueType;
	value: unknown;
	/** Exact source spelling to edit instead of the decoded value (JSON numbers). */
	initialText?: string;
	onCommit: (next: unknown) => void;
	onCancel: () => void;
}

export default function ScalarEditor({ valueType, value, initialText, onCommit, onCancel }: ScalarEditorProps) {
	const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
	const [draft, setDraft] = useState(() => initialText ?? formatInitial(value, valueType));
	const [error, setError] = useState<string | null>(null);
	const composingRef = useRef(false);
	const errorId = useId();

	useEffect(() => {
		const el = inputRef.current;
		if (!el) return;
		el.focus();
		if (el instanceof HTMLInputElement) el.select();
	}, []);

	function commit() {
		// An untouched literal (e.g. 9007199254740993 or 1e400) is kept as written.
		if (initialText !== undefined && draft === initialText) {
			onCancel();
			return;
		}
		let next: unknown = draft;
		if (valueType === "number") {
			try {
				next = parseLosslessNumber(draft);
			} catch (error) {
				setError(error instanceof Error ? error.message : String(error));
				return;
			}
		} else if (valueType === "boolean") {
			next = draft === "true";
		} else if (valueType === "null") {
			next = inferScalarFromInput(draft);
		}
		// Visiting an existing value must preserve its original source spelling.
		if (Object.is(next, value)) onCancel();
		else onCommit(next);
	}

	function handleKeyDown(e: KeyboardEvent) {
		e.stopPropagation();
		if (composingRef.current || e.nativeEvent.isComposing) return;
		if (e.key === "Escape") {
			e.preventDefault();
			onCancel();
		} else if (e.key === "Enter" && (e.currentTarget.tagName !== "TEXTAREA" || e.metaKey || e.ctrlKey)) {
			e.preventDefault();
			commit();
		}
	}

	const compositionProps = {
		onCompositionStart: () => {
			composingRef.current = true;
		},
		onCompositionEnd: () => {
			composingRef.current = false;
		},
	};

	if (valueType === "boolean") {
		return (
			<select
				className="data-editor-scalar-input"
				aria-label="Edit boolean value"
				value={draft}
				onClick={(e) => e.stopPropagation()}
				onChange={(e) => setDraft(e.target.value)}
				onBlur={commit}
				onKeyDown={handleKeyDown}
				autoFocus
			>
				<option value="true">true</option>
				<option value="false">false</option>
			</select>
		);
	}

	const placeholder =
		valueType === "null"
			? "Type a value (string, number, true, false, null)"
			: undefined;

	// Multiline strings must not go through <input type="text">: text inputs
	// strip newline characters per the HTML standard, so editing a multiline
	// value through one can silently delete line breaks. Use a textarea that
	// preserves semantic newline content.
	const multiline =
		valueType === "string" && (/[\r\n]/.test(draft) || (typeof value === "string" && /[\r\n]/.test(value)));

	if (multiline) {
		return (
			<span className="data-editor-scalar-multiline">
				<textarea
					ref={inputRef as Ref<HTMLTextAreaElement>}
					className="data-editor-scalar-input data-editor-scalar-textarea"
					aria-label="Edit string value"
					aria-multiline="true"
					rows={Math.min(10, Math.max(3, draft.split("\n").length + 1))}
					value={draft}
					onClick={(e) => e.stopPropagation()}
					onChange={(e) => {
						setDraft(e.target.value);
						setError(null);
					}}
					onBlur={commit}
					onKeyDown={handleKeyDown}
					{...compositionProps}
				/>
				{error && (
					<span id={errorId} className="data-editor-scalar-error" role="alert">
						{error}
					</span>
				)}
			</span>
		);
	}

	return (
		<span className="data-editor-scalar-singleline">
			<input
				ref={inputRef as Ref<HTMLInputElement>}
				className="data-editor-scalar-input"
				type="text"
				aria-label={`Edit ${valueType} value`}
				aria-describedby={error ? errorId : undefined}
				aria-invalid={error ? true : undefined}
				placeholder={placeholder}
				value={draft}
				onClick={(e) => e.stopPropagation()}
				onChange={(e) => {
					setDraft(e.target.value);
					setError(null);
				}}
				onBlur={commit}
				onKeyDown={handleKeyDown}
				{...compositionProps}
			/>
			{error && (
				<span id={errorId} className="data-editor-scalar-error" role="alert">
					{error}
				</span>
			)}
		</span>
	);
}

function formatInitial(value: unknown, valueType: ValueType): string {
	if (valueType === "string") return typeof value === "string" ? value : "";
	if (valueType === "number" && Object.is(value, -0)) return "-0";
	if (valueType === "number") return typeof value === "number" ? String(value) : "0";
	if (valueType === "boolean") return value ? "true" : "false";
	return "";
}

function inferScalarFromInput(raw: string): unknown {
	const trimmed = raw.trim();
	if (trimmed === "") return null;
	if (/^(true|false)$/i.test(trimmed)) return trimmed.toLowerCase() === "true";
	if (/^null$/i.test(trimmed)) return null;
	if (/^-?\d+$/.test(trimmed)) {
		const n = Number(trimmed);
		if (Number.isSafeInteger(n)) return n;
	}
	if (/^-?\d+\.\d+([eE][+-]?\d+)?$/.test(trimmed) || /^-?\d+[eE][+-]?\d+$/.test(trimmed)) {
		try {
			return parseLosslessNumber(trimmed);
		} catch {
			return raw;
		}
	}
	return raw;
}
