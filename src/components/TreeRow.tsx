import {
	memo,
	useState,
	type CSSProperties,
	type MouseEvent as ReactMouseEvent,
} from "react";
import { Icon } from "./Icon";
import type { TreeNode } from "../model/tree";
import type { StructuredValueType } from "../model/operations";
import type { NodeDiagnostic } from "../model/diagnostics";
import ScalarEditor from "./ScalarEditor";
import KeyEditor from "./KeyEditor";
import type { TreeActions } from "./TreePane";

export type EditField = "value" | "key";

interface TreeRowProps {
	domId: string;
	node: TreeNode;
	selected: boolean;
	currentMatch: boolean;
	expanded: boolean;
	matchKey: boolean;
	matchValue: boolean;
	diagnostics: NodeDiagnostic[];
	showAnchors: boolean;
	actions: TreeActions;
	editing: EditField | null;
	onStartEdit: (node: TreeNode, field: EditField) => void;
	onFinishEdit: (returnFocus?: boolean) => void;
}

const CONVERT_TYPES: StructuredValueType[] = ["string", "number", "boolean", "null", "object", "array"];

interface IconButtonProps {
	icon: string;
	title: string;
	onClick: (e: ReactMouseEvent) => void;
	variant?: "danger";
}

function IconButton({ icon, title, onClick, variant }: IconButtonProps) {
	return (
		<button type="button" title={title} aria-label={title} onClick={onClick}
			className={variant === "danger" ? "is-danger" : undefined}>
			<Icon name={icon} />
		</button>
	);
}

function TreeRow(props: TreeRowProps) {
	const {
		domId,
		node,
		selected,
		currentMatch,
		expanded,
		matchKey,
		matchValue,
		diagnostics,
		showAnchors,
		actions,
		editing,
		onStartEdit,
		onFinishEdit,
	} = props;

	const [hovered, setHovered] = useState(false);

	const indent = `min(${node.depth * 16 + 4}px, 25%)`;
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
		"--data-editor-indent": indent,
	} as CSSProperties;

	return (
		<div
			id={domId}
			className={className}
			style={rowStyle}
			onClick={() => actions.onSelect(node)}
			onMouseEnter={() => setHovered(true)}
			onMouseLeave={() => setHovered(false)}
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
					actions.onToggleExpand(node);
				}}
			/>

			<span className="data-editor-key">
				{editing === "key" && node.key !== null ? (
					<KeyEditor
						name={node.key}
						onFinish={onFinishEdit}
						onCommit={(draft) => actions.onCommitKey(node, draft)}
					/>
				) : node.key !== null ? (
					<span
						title={node.key}
						className={matchKey ? "data-editor-match" : undefined}
						onDoubleClick={(e) => {
							e.stopPropagation();
							onStartEdit(node, "key");
						}}
					>
						{node.key || '""'}
					</span>
				) : node.index !== null ? (
					<span className="data-editor-index">{node.index}</span>
				) : (
					<span className="data-editor-index">root</span>
				)}
			</span>

			<select
				className={`data-editor-type data-editor-type-${node.valueType}`}
				aria-label="Convert type"
				title="Convert type"
				tabIndex={selected ? 0 : -1}
				value={node.valueType}
				onClick={(event) => event.stopPropagation()}
				onChange={(event) => {
					const nextType = event.currentTarget.value as StructuredValueType;
					// A pending, cancelled or refused conversion must keep the prior type.
					event.currentTarget.value = node.valueType;
					actions.onConvertType(node, nextType);
				}}
			>
				{CONVERT_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
			</select>

			{diagnostics.length > 0 && (
				<Icon
					name={diagnosticIcon}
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
				{editing === "value" && editable ? (
					<ScalarEditor
						valueType={node.valueType}
						value={actions.getValueAt(node)}
						initialText={
							node.valueType === "number" && node.path.format === "json" ? node.valuePreview : undefined
						}
						onCommit={(next, returnFocus) => {
							onFinishEdit(returnFocus);
							actions.onCommitValue(node, next);
						}}
						onCancel={onFinishEdit}
					/>
				) : (
					<span
						title={node.valuePreview}
						className={matchValue ? "data-editor-match" : undefined}
						onDoubleClick={(e) => {
							if (!editable) return;
							e.stopPropagation();
							onStartEdit(node, "value");
						}}
					>
						{node.valuePreview}
					</span>
				)}
			</span>

			{(selected || hovered) && (
				<span
					className="data-editor-row-actions"
					onClick={(e) => e.stopPropagation()}
				>
					{node.expandable && (
						<IconButton icon="plus" title="Add child" onClick={() => actions.onAddChild(node)} />
					)}
					{node.key !== null && (
						<IconButton icon="pencil" title="Edit key" onClick={() => onStartEdit(node, "key")} />
					)}
					{editable && (
						<IconButton icon="pencil-line" title="Edit value" onClick={() => onStartEdit(node, "value")} />
					)}
					{node.depth > 0 && (
						<>
							<IconButton icon="copy" title="Duplicate" onClick={() => actions.onDuplicate(node)} />
							<IconButton icon="arrow-up" title="Move up" onClick={() => actions.onMoveUp(node)} />
							<IconButton icon="arrow-down" title="Move down" onClick={() => actions.onMoveDown(node)} />
							<IconButton icon="trash-2" title="Delete" variant="danger" onClick={() => actions.onDelete(node)} />
						</>
					)}
				</span>
			)}
		</div>
	);
}

export default memo(TreeRow);

interface DisclosureButtonProps {
	expandable: boolean;
	expanded: boolean;
	onToggle: (e: ReactMouseEvent) => void;
}

function DisclosureButton({ expandable, expanded, onToggle }: DisclosureButtonProps) {
	return (
		<button
			type="button"
			className="data-editor-disclosure"
			disabled={!expandable}
			onClick={onToggle}
			aria-label={expanded ? "Collapse" : "Expand"}
			tabIndex={-1}
		>
			{expandable && <Icon name={expanded ? "chevron-down" : "chevron-right"} />}
		</button>
	);
}
