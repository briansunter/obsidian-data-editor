import { useEffect, useId, useRef, type RefObject } from "react";
import type { DataOperation } from "../model/operations";
import { pathToJsonPointer } from "../model/path";
import type { EditPreview } from "../app/documentOperations";

interface EditConfirmationProps {
	operation: DataOperation;
	reason: string;
	preview?: EditPreview;
	documentNumber?: number;
	focusTarget: RefObject<HTMLElement | null>;
	onCancel: () => void;
	onConfirm: () => void;
}

export default function EditConfirmation({
	operation, reason, preview, documentNumber, focusTarget, onCancel, onConfirm,
}: EditConfirmationProps) {
	const dialog = useRef<HTMLDialogElement>(null);
	const descriptionId = useId();
	const path = operation.type === "insert-child" ? operation.parentPath : operation.path;
	const title = operation.type === "convert-node"
		? `Convert to ${operation.nextType}?`
		: operation.type === "duplicate-node" ? "Duplicate this value?" : "Apply this edit?";

	useEffect(() => {
		const el = dialog.current;
		el?.showModal();
		return () => el?.close();
	}, []);

	function finish(action: () => void) {
		// Close synchronously before unmounting. The original trigger may be a
		// transient row button or editor, so return to the stable tree instead.
		dialog.current?.close();
		focusTarget.current?.focus({ preventScroll: true });
		action();
	}

	return (
		<dialog ref={dialog} className="data-editor-confirm" aria-label={title} aria-describedby={descriptionId}
			onCancel={(event) => {
				event.preventDefault();
				finish(onCancel);
			}}>
			<h3>{title}</h3>
			<div id={descriptionId}>
				<code className="data-editor-confirm-path">
					{documentNumber !== undefined && `Doc ${documentNumber} · `}
					{pathToJsonPointer(path) || "root"}
				</code>
				<p>{reason}</p>
				{preview && (
					<dl>
						<dt>Current</dt><dd>{preview.before}</dd>
						<dt>New</dt><dd>{preview.after}</dd>
					</dl>
				)}
			</div>
			<div className="data-editor-confirm-actions">
				<button type="button" onClick={() => finish(onCancel)}>Cancel</button>
				<button type="button" className="mod-warning" onClick={() => finish(onConfirm)}>Apply edit</button>
			</div>
		</dialog>
	);
}
