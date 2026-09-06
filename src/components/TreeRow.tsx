import {
	useEffect,
	useRef,
	useState,
	type CSSProperties,
	type KeyboardEvent as ReactKeyboardEvent,
	type MouseEvent as ReactMouseEvent,
} from "react";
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
	domId: string;
	menuIdPrefix: string;
	node: TreeNode;
	getCurrentValue: () => unknown;
	selected: boolean;
	currentMatch: boolean;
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
	ariaHasPopup?: "menu";
	ariaExpanded?: boolean;
	ariaControls?: string;
}

function IconButton({
	icon,
	title,
	onClick,
	disabled,
	className,
	variant,
	active,
	ariaHasPopup,
	ariaExpanded,
	ariaControls,
}: IconButtonProps) {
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
			aria-haspopup={ariaHasPopup}
			aria-expanded={ariaExpanded}
			aria-controls={ariaControls}
		/>
	);
}

interface IconSpanProps {
	icon: string;
	className?: string;
	title?: string;
	label?: string;
}

function IconSpan({ icon, className, title, label }: IconSpanProps) {
	const ref = useRef<HTMLSpanElement | null>(null);
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		el.innerHTML = "";
		setIcon(el as unknown as HTMLElement, icon);
	}, [icon]);
	return (
		<span
			ref={ref}
			className={className}
			title={title}
			role={label ? "img" : undefined}
			aria-label={label}
			aria-hidden={label ? undefined : true}
		/>
	);
}

export default function TreeRow(props: TreeRowProps) {
	const {
		domId,
		menuIdPrefix,
		node,
		getCurrentValue,
		selected,
		currentMatch,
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
	const diagnosticSeverity = hasError ? "error" : hasWarning ? "warning" : "info";
	const diagnosticIcon =
		diagnosticSeverity === "error"
			? "alert-circle"
			: diagnosticSeverity === "warning"
				? "alert-triangle"
				: "info";
	const diagnosticLabel = diagnostics
		.map((diagnostic) => `${diagnostic.severity}: ${diagnostic.message}`)
		.join(". ");
	const convertMenuId = `data-editor-convert-menu-${menuIdPrefix}-${node.id}`;
	const className = [
		"data-editor-row",
		selected && "data-editor-row-selected",
		currentMatch && "data-editor-row-current-match",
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
			id={domId}
			className={className}
			style={rowStyle}
			onClick={onSelect}
			role="treeitem"
			aria-level={node.depth + 1}
			aria-selected={selected || undefined}
			aria-current={currentMatch ? "true" : undefined}
			aria-expanded={ariaExpanded}
			tabIndex={-1}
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
						aria-label={`Edit key ${node.key}`}
						value={keyDraft}
						autoFocus
						onClick={(e) => e.stopPropagation()}
						onChange={(e) => setKeyDraft(e.target.value)}
						onBlur={() => {
							setEditingKey(false);
							if (keyDraft !== node.key) onCommitKey(keyDraft);
						}}
						onKeyDown={(e) => {
							e.stopPropagation();
							if ((e.nativeEvent as unknown as { isComposing?: boolean }).isComposing) return;
							if (e.key === "Enter") {
								e.preventDefault();
								setEditingKey(false);
								if (keyDraft !== node.key) onCommitKey(keyDraft);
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
					icon={diagnosticIcon}
					className={`data-editor-diagnostic-marker data-editor-diagnostic-marker-${diagnosticSeverity}`}
					label={diagnosticLabel}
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
							value={getCurrentValue()}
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

			<span
				className="data-editor-row-actions"
				onClick={(e) => e.stopPropagation()}
				onKeyDown={(e: ReactKeyboardEvent<HTMLSpanElement>) => {
					// Tree navigation is owned by the row wrapper. Controls inside a row
					// must retain their normal keyboard behavior instead.
					e.stopPropagation();
					if (e.key === "Escape" && showConvert) {
						e.preventDefault();
						setShowConvert(false);
					}
				}}
			>
					{node.expandable && (
						<IconButton icon="plus" title="Add child" onClick={onAddChild} />
					)}
					{node.key !== null && (
						<IconButton
							icon="pencil"
							title="Edit key"
							onClick={() => {
								setKeyDraft(node.key ?? "");
								setEditingKey(true);
							}}
						/>
					)}
					{editable && (
						<IconButton icon="pencil-line" title="Edit value" onClick={() => setEditingValue(true)} />
					)}
				<IconButton
					icon="repeat-2"
					title="Convert type"
					active={showConvert}
					ariaHasPopup="menu"
					ariaExpanded={showConvert}
					ariaControls={showConvert ? convertMenuId : undefined}
					onClick={() => setShowConvert((v) => !v)}
				/>
				{showConvert && (
					<span id={convertMenuId} className="data-editor-convert-menu" role="menu" aria-label="Convert type">
						{CONVERT_TYPES.map((t) => (
							<button
								key={t}
								type="button"
								role="menuitem"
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
