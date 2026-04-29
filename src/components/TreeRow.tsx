import { useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import { setIcon } from "obsidian";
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

interface IconButtonProps {
	icon: string;
	title: string;
	onClick: (e: ReactMouseEvent) => void;
	disabled?: boolean;
	className?: string;
	variant?: "default" | "danger";
	active?: boolean;
}

function IconButton({ icon, title, onClick, disabled, className, variant, active }: IconButtonProps) {
	const ref = useRef<HTMLButtonElement | null>(null);
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		el.innerHTML = "";
		setIcon(el, icon);
	}, [icon]);
	const cls = [className, variant === "danger" ? "is-danger" : null, active ? "is-active" : null]
		.filter(Boolean)
		.join(" ");
	return (
		<button
			ref={ref}
			type="button"
			title={title}
			aria-label={title}
			onClick={onClick}
			disabled={disabled}
			className={cls || undefined}
			tabIndex={-1}
		/>
	);
}

interface IconSpanProps {
	icon: string;
	className?: string;
	title?: string;
}

function IconSpan({ icon, className, title }: IconSpanProps) {
	const ref = useRef<HTMLSpanElement | null>(null);
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		el.innerHTML = "";
		setIcon(el as unknown as HTMLElement, icon);
	}, [icon]);
	return <span ref={ref} className={className} title={title} aria-hidden="true" />;
}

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
	const isScalarValueType =
		node.valueType === "string" ||
		node.valueType === "number" ||
		node.valueType === "boolean" ||
		node.valueType === "null";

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
	const rowStyle: CSSProperties = {
		paddingLeft: indent,
		// CSS variable consumed by .data-editor-row::before for indentation guides
		["--data-editor-indent" as keyof CSSProperties as string]: `${indent}px`,
	} as CSSProperties;

	return (
		<div
			className={className}
			style={rowStyle}
			onClick={onSelect}
			role="treeitem"
			aria-level={node.depth + 1}
			aria-selected={selected || undefined}
			aria-expanded={ariaExpanded}
			tabIndex={selected ? 0 : -1}
		>
			<DisclosureButton
				expandable={node.expandable && node.childCount > 0}
				expanded={expanded}
				onToggle={(e) => {
					e.stopPropagation();
					onToggleExpand();
				}}
			/>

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

			<span className={`data-editor-type data-editor-type-${node.valueType}`}>{node.valueType}</span>

			{diagnostics.length > 0 && (
				<IconSpan
					icon={hasError ? "alert-circle" : "alert-triangle"}
					className={`data-editor-diagnostic-marker data-editor-diagnostic-marker-${
						hasError ? "error" : "warning"
					}`}
					title={diagnostics.map((d) => d.message).join("\n")}
				/>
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

			<span className={`data-editor-value${isScalarValueType ? ` data-editor-value-${node.valueType}` : ""}`}>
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
					<IconButton icon="plus" title="Add child" onClick={onAddChild} />
				)}
				<IconButton
					icon="repeat-2"
					title="Convert type"
					active={showConvert}
					onClick={() => setShowConvert((v) => !v)}
				/>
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
						<IconButton icon="copy" title="Duplicate" onClick={onDuplicate} />
						<IconButton icon="arrow-up" title="Move up" onClick={onMoveUp} />
						<IconButton icon="arrow-down" title="Move down" onClick={onMoveDown} />
						<IconButton icon="trash-2" title="Delete" variant="danger" onClick={onDelete} />
					</>
				)}
				<IconButton icon="link" title="Copy path" onClick={onCopyPath} />
			</span>
		</div>
	);
}

interface DisclosureButtonProps {
	expandable: boolean;
	expanded: boolean;
	onToggle: (e: ReactMouseEvent) => void;
}

function DisclosureButton({ expandable, expanded, onToggle }: DisclosureButtonProps) {
	const ref = useRef<HTMLButtonElement | null>(null);
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		el.innerHTML = "";
		if (expandable) setIcon(el, expanded ? "chevron-down" : "chevron-right");
	}, [expandable, expanded]);
	return (
		<button
			ref={ref}
			type="button"
			className="data-editor-disclosure"
			disabled={!expandable}
			onClick={onToggle}
			aria-label={expanded ? "Collapse" : "Expand"}
			tabIndex={-1}
		/>
	);
}
