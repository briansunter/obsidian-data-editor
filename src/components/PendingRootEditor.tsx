import { useEffect, useRef, useState } from "react";

interface PendingRootEditorProps {
	rootType: "object" | "array";
	onMaterialize: (firstKey?: string) => void;
	onCancel: () => void;
}

export default function PendingRootEditor({ rootType, onMaterialize, onCancel }: PendingRootEditorProps) {
	const [keyDraft, setKeyDraft] = useState("");
	const inputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		inputRef.current?.focus();
	}, [rootType]);

	if (rootType === "array") {
		return (
			<div className="data-editor-empty">
				<div className="data-editor-empty-card">
					<div className="data-editor-empty-title">New array</div>
					<div className="data-editor-empty-subtitle">Add the first item to create the array.</div>
					<div className="data-editor-empty-choices">
						<button type="button" onClick={() => onMaterialize()}>+ Add item</button>
						<button type="button" onClick={onCancel}>Cancel</button>
					</div>
				</div>
			</div>
		);
	}

	return (
		<div className="data-editor-empty">
			<div className="data-editor-empty-card">
				<div className="data-editor-empty-title">New object</div>
				<div className="data-editor-empty-subtitle">Add the first key to create the object.</div>
				<div className="data-editor-empty-choices">
					<input
						ref={inputRef}
						className="data-editor-scalar-input"
						type="text"
						placeholder="key"
						aria-label="First object key"
						value={keyDraft}
						onChange={(e) => setKeyDraft(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter") {
								e.preventDefault();
								onMaterialize(keyDraft);
							}
							if (e.key === "Escape") {
								e.preventDefault();
								onCancel();
							}
						}}
					/>
					<button type="button" onClick={() => onMaterialize(keyDraft)}>+ Add key</button>
					<button type="button" onClick={onCancel}>Cancel</button>
				</div>
			</div>
		</div>
	);
}
