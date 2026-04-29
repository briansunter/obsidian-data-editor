import { useState } from "react";
import type { TreeNode } from "../model/tree";
import type { StructuredValueType } from "../model/operations";
import type { NodeDiagnostic } from "../model/diagnostics";
import ScalarEditor from "./ScalarEditor";

export interface TreeRowAction {
	id: string;
	label: string;
	onSelect: () => void;
	disabled?: boolean;
}

interface TreeRowProps {
	node: TreeNode;
	currentValue: unknown;
	selected: boolean;
	expanded: boolean;
	matchKey: boolean;
	matchValue: boolean;
	diagnostics: NodeDiagnostic[];
	showAnchors: boolean;
	onSelect: () => void;
	onToggleExpand: () => void;
	onCommitValue: (next: unknown) => void;
	onCommitKey: (nextKey: string) => void;
	onAddChild: () => void;
	onDelete: () => void;
	onDuplicate: () => void;
	onMoveUp: () => void;
	onMoveDown: () => void;
	onCopyPath: () => void;
	onConvertType: (type: StructuredValueType) => void;
}

const CONVERT_TYPES: StructuredValueType[] = ["string", "number", "boolean", "null", "object", "array"];

export default function TreeRow(props: TreeRowProps) {
	const {
		node,
		currentValue,
		selected,
		expanded,
		matchKey,
		matchValue,
		diagnostics,
		showAnchors,
		onSelect,
		onToggleExpand,
		onCommitValue,
		onCommitKey,
		onAddChild,
		onDelete,
		onDuplicate,
		onMoveUp,
		onMoveDown,
		onCopyPath,
		onConvertType,
	} = props;

	const [editingValue, setEditingValue] = useState(false);
	const [editingKey, setEditingKey] = useState(false);
	const [keyDraft, setKeyDraft] = useState(node.key ?? "");
	const [showConvert, setShowConvert] = useState(false);

	const indent = node.depth * 16 + 4;
	const editable = node.kind === "scalar";

	const hasError = diagnostics.some((d) => d.severity === "error");
	const hasWarning = diagnostics.some((d) => d.severity === "warning");
	const className = [
		"data-editor-row",
		selected && "data-editor-row-selected",
		matchKey && "data-editor-row-match",
		hasError && "data-editor-row-error",
		!hasError && hasWarning && "data-editor-row-warning",
	]
		.filter(Boolean)
		.join(" ");

	const ariaExpanded = node.expandable && node.childCount > 0 ? expanded : undefined;
	return (
		<div
			className={className}
			style={{ paddingLeft: indent }}
			onClick={onSelect}
			role="treeitem"
			aria-level={node.depth + 1}
			aria-selected={selected || undefined}
			aria-expanded={ariaExpanded}
			tabIndex={selected ? 0 : -1}
		>
			<button
				type="button"
				className="data-editor-disclosure"
				disabled={!node.expandable || node.childCount === 0}
				onClick={(e) => {
					e.stopPropagation();
					onToggleExpand();
				}}
				aria-label={expanded ? "Collapse" : "Expand"}
				tabIndex={-1}
			>
				{node.expandable && node.childCount > 0 ? (expanded ? "▾" : "▸") : ""}
			</button>

			<span className="data-editor-key">
				{editingKey && node.key !== null ? (
					<input
						className="data-editor-scalar-input"
						value={keyDraft}
						autoFocus
						onChange={(e) => setKeyDraft(e.target.value)}
						onBlur={() => {
							setEditingKey(false);
							if (keyDraft && keyDraft !== node.key) onCommitKey(keyDraft);
						}}
						onKeyDown={(e) => {
							if (e.key === "Enter") {
								setEditingKey(false);
								if (keyDraft && keyDraft !== node.key) onCommitKey(keyDraft);
							}
							if (e.key === "Escape") {
								setEditingKey(false);
								setKeyDraft(node.key ?? "");
							}
						}}
					/>
				) : node.key !== null ? (
					<span
						className={matchKey ? "data-editor-match" : undefined}
						onDoubleClick={(e) => {
							e.stopPropagation();
							setKeyDraft(node.key ?? "");
							setEditingKey(true);
						}}
					>
						{node.key}
					</span>
				) : node.index !== null ? (
					<span className="data-editor-index">{node.index}</span>
				) : (
					<span className="data-editor-index">root</span>
				)}
			</span>

			<span className="data-editor-type">{node.valueType}</span>

			{diagnostics.length > 0 && (
				<span
					className={`data-editor-diagnostic-marker data-editor-diagnostic-marker-${
						hasError ? "error" : "warning"
					}`}
					title={diagnostics.map((d) => d.message).join("\n")}
				>
					{hasError ? "⨯" : "!"}
				</span>
			)}

			{node.metadata && (
				<span className="data-editor-row-meta">
					{showAnchors && node.metadata.anchor && (
						<span className="data-editor-badge data-editor-badge-anchor" title={`Anchor: ${node.metadata.anchor}`}>
							&{node.metadata.anchor}
						</span>
					)}
					{showAnchors && node.metadata.alias && (
						<span className="data-editor-badge data-editor-badge-alias" title={`Alias of ${node.metadata.alias}`}>
							*{node.metadata.alias}
						</span>
					)}
					{node.metadata.tag && (
						<span className="data-editor-badge data-editor-badge-tag" title={`Tag: ${node.metadata.tag}`}>
							{node.metadata.tag}
						</span>
					)}
					{node.metadata.hasComment && (
						<span
							className="data-editor-badge data-editor-badge-comment"
							title={node.metadata.commentText ?? "Has comment"}
						>
							#
						</span>
					)}
				</span>
			)}

			<span className="data-editor-value">
				{editingValue && editable ? (
					<ScalarEditor
						valueType={node.valueType}
						value={currentValue}
						onCommit={(next) => {
							setEditingValue(false);
							onCommitValue(next);
						}}
						onCancel={() => setEditingValue(false)}
					/>
				) : (
					<span
						className={matchValue ? "data-editor-match" : undefined}
						onDoubleClick={(e) => {
							if (!editable) return;
							e.stopPropagation();
							setEditingValue(true);
						}}
					>
						{node.valuePreview}
					</span>
				)}
			</span>

			<span className="data-editor-row-actions" onClick={(e) => e.stopPropagation()}>
				{node.expandable && (
					<button type="button" title="Add child" onClick={onAddChild}>
						+
					</button>
				)}
				<button
					type="button"
					title="Convert type"
					onClick={() => setShowConvert((v) => !v)}
				>
					⇋
				</button>
				{showConvert && (
					<span className="data-editor-convert-menu">
						{CONVERT_TYPES.map((t) => (
							<button
								key={t}
								type="button"
								onClick={() => {
									setShowConvert(false);
									onConvertType(t);
								}}
							>
								{t}
							</button>
						))}
					</span>
				)}
				{node.depth > 0 && (
					<>
						<button type="button" title="Duplicate" onClick={onDuplicate}>
							⎘
						</button>
						<button type="button" title="Move up" onClick={onMoveUp}>
							↑
						</button>
						<button type="button" title="Move down" onClick={onMoveDown}>
							↓
						</button>
						<button type="button" title="Delete" onClick={onDelete}>
							✕
						</button>
					</>
				)}
				<button type="button" title="Copy path" onClick={onCopyPath}>
					⧉
				</button>
			</span>
		</div>
	);
}
