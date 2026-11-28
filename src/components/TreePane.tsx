import { useEffect, useId, useRef, type KeyboardEvent } from "react";
import type { TreeNode } from "../model/tree";
import type { StructuredValueType } from "../model/operations";
import type { NodeDiagnostic } from "../model/diagnostics";
import { computeVisibleWindow, MAX_RENDERED_ROWS } from "../app/treeState";
import TreeRow from "./TreeRow";

export { MAX_RENDERED_ROWS };
export type { VisibleRowWindow } from "../app/treeState";

interface TreePaneProps {
	rows: TreeNode[];
	selectedId: string | null;
	/** Explicit reveal target; falls back to match-then-selection. */
	anchorId?: string | null;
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
}

function treeItemDomId(instanceId: string, id: string): string {
	return `data-editor-treeitem-${instanceId}-${id}`;
}

export default function TreePane(props: TreePaneProps) {
	const {
		rows,
		selectedId,
		anchorId: anchorIdProp,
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
	} = props;
	const treeRef = useRef<HTMLDivElement | null>(null);
	const treeInstanceId = useId().replace(/:/g, "");

	const anchorId = anchorIdProp ?? currentMatchId ?? selectedId;
	const windowed = computeVisibleWindow(rows, anchorId);

	useEffect(() => {
		if (!anchorId) return;
		const target = treeRef.current?.ownerDocument.getElementById(
			treeItemDomId(treeInstanceId, anchorId),
		);
		target?.scrollIntoView({ block: "nearest" });
	}, [anchorId, rows, selectedId, treeInstanceId, windowed.start]);

	function selectRow(row: TreeNode | undefined) {
		if (!row) return;
		treeRef.current?.focus({ preventScroll: true });
		onSelect(row);
	}

	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey) return;
		const index = rows.findIndex((row) => row.id === anchorId);
		const row = rows[index];
		let target: TreeNode | undefined;
		switch (event.key) {
			case "Home": target = rows[0]; break;
			case "End": target = rows[rows.length - 1]; break;
			case "ArrowDown": target = rows[Math.min(rows.length - 1, index + 1)]; break;
			case "ArrowUp": target = rows[Math.max(0, index - 1)]; break;
			case "ArrowLeft":
				if (row?.childCount && expandedIds.has(row.id)) onToggleExpand(row);
				else if (row?.parentId) target = rows.find((parent) => parent.id === row.parentId);
				break;
			case "ArrowRight":
				if (row?.childCount) {
					if (expandedIds.has(row.id)) target = rows[index + 1];
					else onToggleExpand(row);
				}
				break;
			case "Enter":
				if (row?.childCount) onToggleExpand(row);
				else return;
				break;
			default: return;
		}
		event.preventDefault();
		if (target) selectRow(target);
	}

	return (
		<>
			{rows.length > MAX_RENDERED_ROWS && (
				<div className="data-editor-row-budget">
					<button type="button" disabled={windowed.start === 0} onClick={() => selectRow(rows[windowed.start - 1])}>
						Previous rows
					</button>
					<span role="status">{windowed.start + 1}–{windowed.end + 1} of {rows.length}</span>
					<button type="button" disabled={windowed.end === rows.length - 1} onClick={() => selectRow(rows[windowed.end + 1])}>
						Next rows
					</button>
				</div>
			)}
			<div
				ref={treeRef}
				className="data-editor-tree"
				role="tree"
				aria-label="Data tree"
				aria-activedescendant={selectedId && windowed.visible.some((row) => row.id === selectedId) ? treeItemDomId(treeInstanceId, selectedId) : undefined}
				tabIndex={0}
				onKeyDown={onKeyDown}
			>
				{windowed.visible.map((node) => (
					<TreeRow
						key={node.id}
						domId={treeItemDomId(treeInstanceId, node.id)}
						node={node}
						getCurrentValue={() => getValueAt(node)}
						selected={selectedId === node.id}
						currentMatch={currentMatchId === node.id}
						expanded={expandedIds.has(node.id)}
						matchKey={keyMatchIds.has(node.id)}
						matchValue={valueMatchIds.has(node.id)}
						diagnostics={diagnosticsByPathId.get(node.id) ?? []}
						showAnchors={showYamlAnchors}
						onSelect={() => selectRow(node)}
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
		</>
	);
}
