import { useEffect, useRef, useState } from "react";
import type { ValueType } from "../model/tree";

interface ScalarEditorProps {
	valueType: ValueType;
	value: unknown;
	onCommit: (next: unknown) => void;
	onCancel: () => void;
}

export default function ScalarEditor({ valueType, value, onCommit, onCancel }: ScalarEditorProps) {
	const inputRef = useRef<HTMLInputElement>(null);
	const [draft, setDraft] = useState(() => formatInitial(value, valueType));

	useEffect(() => {
		const el = inputRef.current;
		if (!el) return;
		el.focus();
		el.select();
	}, []);

	function commit() {
		if (valueType === "number") {
			const trimmed = draft.trim();
			if (trimmed.length === 0) {
				onCancel();
				return;
			}
			const n = Number(trimmed);
			if (!Number.isFinite(n)) {
				onCancel();
				return;
			}
			onCommit(n);
			return;
		}
		if (valueType === "boolean") {
			const s = draft.trim().toLowerCase();
			if (s === "true") onCommit(true);
			else if (s === "false") onCommit(false);
			else onCancel();
			return;
		}
		if (valueType === "null") {
			onCommit(inferScalarFromInput(draft));
			return;
		}
		onCommit(draft);
	}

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

	return (
		<input
			ref={inputRef}
			className="data-editor-scalar-input"
			type="text"
			aria-label={`Edit ${valueType} value`}
			placeholder={placeholder}
		value={draft}
		onClick={(e) => e.stopPropagation()}
		onChange={(e) => setDraft(e.target.value)}
			onBlur={commit}
		onKeyDown={(e) => {
			e.stopPropagation();
			if (e.key === "Enter") {
					e.preventDefault();
					commit();
				}
				if (e.key === "Escape") {
					e.preventDefault();
					onCancel();
				}
			}}
		/>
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
