import { useEffect, useId, useRef, type KeyboardEventHandler } from "react";
import type { TreeNode } from "../model/tree";
import type { StructuredValueType } from "../model/operations";
import type { NodeDiagnostic } from "../model/diagnostics";
import TreeRow from "./TreeRow";

interface TreePaneProps {
	rows: TreeNode[];
	selectedId: string | null;
	expandedIds: Set<string>;
	keyMatchIds: Set<string>;
	valueMatchIds: Set<string>;
	currentMatchId: string | null;
	diagnosticsByPathId: Map<string, NodeDiagnostic[]>;
	showYamlAnchors: boolean;
	getValueAt: (node: TreeNode) => unknown;
	onSelect: (node: TreeNode) => void;
	onToggleExpand: (node: TreeNode) => void;
	onCommitValue: (node: TreeNode, value: unknown) => void;
	onCommitKey: (node: TreeNode, key: string) => void;
	onAddChild: (node: TreeNode) => void;
	onDelete: (node: TreeNode) => void;
	onDuplicate: (node: TreeNode) => void;
	onMoveUp: (node: TreeNode) => void;
	onMoveDown: (node: TreeNode) => void;
	onCopyPath: (node: TreeNode) => void;
	onConvertType: (node: TreeNode, type: StructuredValueType) => void;
	onKeyDown: KeyboardEventHandler<HTMLDivElement>;
}

function treeItemDomId(instanceId: string, id: string): string {
	return `data-editor-treeitem-${instanceId}-${id}`;
}

/** Bound per-frame rendering work: a flat 100k-item array must not emit 100k rows. */
export const MAX_RENDERED_ROWS = 2000;

export default function TreePane(props: TreePaneProps) {
	const {
		rows,
		selectedId,
		expandedIds,
		keyMatchIds,
		valueMatchIds,
		currentMatchId,
		diagnosticsByPathId,
		showYamlAnchors,
		getValueAt,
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
		onKeyDown,
	} = props;
	const treeRef = useRef<HTMLDivElement | null>(null);
	const treeInstanceId = useId().replace(/:/g, "");

	useEffect(() => {
		const targetId = currentMatchId ?? selectedId;
		if (!targetId) return;
		const target = treeRef.current?.ownerDocument.getElementById(
			treeItemDomId(treeInstanceId, targetId),
		);
		target?.scrollIntoView({ block: "nearest" });
	}, [currentMatchId, rows, selectedId, treeInstanceId]);

	return (
		<div
			ref={treeRef}
			className="data-editor-tree"
			role="tree"
			aria-label="Data tree"
			aria-activedescendant={selectedId ? treeItemDomId(treeInstanceId, selectedId) : undefined}
			tabIndex={0}
			onKeyDown={onKeyDown}
		>
			{rows.length > MAX_RENDERED_ROWS && (
				<div className="data-editor-row-budget" role="status">
					Showing {MAX_RENDERED_ROWS} of {rows.length} rows. Collapse sections or refine search to see more.
				</div>
			)}
			{rows.slice(0, MAX_RENDERED_ROWS).map((node) => (
				<TreeRow
					key={node.id}
					domId={treeItemDomId(treeInstanceId, node.id)}
					menuIdPrefix={treeInstanceId}
					node={node}
					getCurrentValue={() => getValueAt(node)}
					selected={selectedId === node.id}
					currentMatch={currentMatchId === node.id}
					expanded={expandedIds.has(node.id)}
					matchKey={keyMatchIds.has(node.id)}
					matchValue={valueMatchIds.has(node.id)}
					diagnostics={diagnosticsByPathId.get(node.id) ?? []}
					showAnchors={showYamlAnchors}
					onSelect={() => {
						treeRef.current?.focus();
						onSelect(node);
					}}
					onToggleExpand={() => onToggleExpand(node)}
					onCommitValue={(v) => onCommitValue(node, v)}
					onCommitKey={(k) => onCommitKey(node, k)}
					onAddChild={() => onAddChild(node)}
					onDelete={() => onDelete(node)}
					onDuplicate={() => onDuplicate(node)}
					onMoveUp={() => onMoveUp(node)}
					onMoveDown={() => onMoveDown(node)}
					onCopyPath={() => onCopyPath(node)}
					onConvertType={(t) => onConvertType(node, t)}
				/>
			))}
		</div>
	);
}
