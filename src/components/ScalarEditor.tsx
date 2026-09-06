import { useEffect, useRef, useState, type KeyboardEvent, type Ref } from "react";
import type { ValueType } from "../model/tree";

interface ScalarEditorProps {
	valueType: ValueType;
	value: unknown;
	onCommit: (next: unknown) => void;
	onCancel: () => void;
}

export default function ScalarEditor({ valueType, value, onCommit, onCancel }: ScalarEditorProps) {
	const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
	const [draft, setDraft] = useState(() => formatInitial(value, valueType));
	const [error, setError] = useState<string | null>(null);
	const composingRef = useRef(false);

	useEffect(() => {
		const el = inputRef.current;
		if (!el) return;
		el.focus();
		if (el instanceof HTMLInputElement) el.select();
	}, []);

	function commit() {
		if (valueType === "number") {
			const trimmed = draft.trim();
			if (trimmed.length === 0) {
				setError("Enter a number");
				return;
			}
			const n = Number(trimmed);
			if (!Number.isFinite(n)) {
				setError(`"${trimmed}" is not a finite number`);
				return;
			}
			setError(null);
			onCommit(n);
			return;
		}
		if (valueType === "boolean") {
			const s = draft.trim().toLowerCase();
			if (s === "true") onCommit(true);
			else if (s === "false") onCommit(false);
			else setError(`"${draft}" is not "true" or "false"`);
			return;
		}
		if (valueType === "null") {
			onCommit(inferScalarFromInput(draft));
			return;
		}
		setError(null);
		onCommit(draft);
	}

	function handleKeyDown(e: KeyboardEvent) {
		e.stopPropagation();
		// Do not hijack Enter while an IME is composing (e.g. CJK input):
		// that Enter finalizes composition, it must not commit the field.
		if (composingRef.current && e.key === "Enter") return;
		if ((e.nativeEvent as unknown as { isComposing?: boolean }).isComposing) return;
		if (e.key === "Enter" && !(e.target instanceof HTMLTextAreaElement && !e.metaKey && !e.ctrlKey)) {
			e.preventDefault();
			commit();
		} else if (e.key === "Enter" && e.target instanceof HTMLTextAreaElement && (e.metaKey || e.ctrlKey)) {
			e.preventDefault();
			commit();
		}
		if (e.key === "Escape") {
			e.preventDefault();
			onCancel();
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
				onKeyDown={(e) => {
					e.stopPropagation();
					if (composingRef.current) return;
					if (e.key === "Enter") commit();
					if (e.key === "Escape") onCancel();
				}}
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
		valueType === "string" && (draft.includes("\n") || (typeof value === "string" && value.includes("\n")));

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
					<span className="data-editor-scalar-error" role="alert">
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
				<span className="data-editor-scalar-error" role="alert">
					{error}
				</span>
			)}
		</span>
	);
}

function formatInitial(value: unknown, valueType: ValueType): string {
	if (valueType === "string") return typeof value === "string" ? value : "";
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
		const n = Number(trimmed);
		if (Number.isFinite(n)) return n;
	}
	return raw;
}
