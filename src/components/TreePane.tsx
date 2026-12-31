import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { TreeNode } from "../model/tree";
import type { StructuredValueType } from "../model/operations";
import type { NodeDiagnostic } from "../model/diagnostics";
import { computeVisibleWindow, MAX_RENDERED_ROWS } from "../app/treeState";
import TreeRow, { type EditField } from "./TreeRow";
import TreePath from "./TreePath";

export { MAX_RENDERED_ROWS };
export type { VisibleRowWindow } from "../app/treeState";

const EMPTY_DIAGNOSTICS: NodeDiagnostic[] = [];

interface TreePaneProps extends TreeActions {
	treeRef?: RefObject<HTMLDivElement | null>;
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
}

export interface TreeActions {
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
		onConvertType,
	} = props;
	const localTree = useRef<HTMLDivElement | null>(null);
	const treeRef = props.treeRef ?? localTree;
	const treeInstanceId = useId().replace(/:/g, "");

	const [edit, setEdit] = useState<{ id: string; field: EditField } | null>(null);
	const returnFocus = useRef(false);
	useLayoutEffect(() => {
		if (!edit && returnFocus.current) {
			returnFocus.current = false;
			treeRef.current?.focus({ preventScroll: true });
		}
	}, [edit, treeRef]);

	const anchorId = anchorIdProp ?? currentMatchId ?? selectedId;
	const windowed = computeVisibleWindow(rows, anchorId);
	const anchor = anchorId ? windowed.visible.find((row) => row.id === anchorId) : undefined;
	const path = anchor?.path ?? rows[0]?.path;

	useEffect(() => {
		if (!anchorId) return;
		const target = treeRef.current?.ownerDocument.getElementById(
			treeItemDomId(treeInstanceId, anchorId),
		);
		target?.scrollIntoView({ block: "nearest" });
	}, [anchorId, rows, selectedId, treeInstanceId, windowed.start, edit, treeRef]);

	const selectRow = useCallback((row: TreeNode | undefined) => {
		if (!row) return;
		treeRef.current?.focus({ preventScroll: true });
		onSelect(row);
	}, [onSelect, treeRef]);

	const startEdit = useCallback((node: TreeNode, field: EditField) => {
		onSelect(node);
		setEdit({ id: node.id, field });
	}, [onSelect]);
	const finishEdit = useCallback((focusTree = false) => {
		returnFocus.current = focusTree;
		setEdit(null);
	}, []);

	// Stable props let unchanged rows skip rendering when the selection moves.
	const actions = useMemo<TreeActions>(() => ({
		getValueAt, onSelect: selectRow, onCommitValue, onCommitKey,
		onToggleExpand: (node) => {
			treeRef.current?.focus({ preventScroll: true });
			onToggleExpand(node);
		},
		onAddChild: (node) => {
			treeRef.current?.focus({ preventScroll: true });
			onAddChild(node);
		},
		onDelete, onDuplicate, onMoveUp, onMoveDown, onConvertType,
	}), [getValueAt, selectRow, onToggleExpand, onCommitValue, onCommitKey,
		onAddChild, onDelete, onDuplicate, onMoveUp, onMoveDown, onConvertType, treeRef]);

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
				else if (row?.kind === "scalar") startEdit(row, "value");
				else return;
				break;
			case "F2":
				if (!row || row.key === null) return;
				startEdit(row, "key");
				break;
			default: return;
		}
		event.preventDefault();
		if (target) selectRow(target);
	}

	return (
		<>
			{path && <TreePath path={path} onNavigate={(id) => selectRow(rows.find((row) => row.id === id))} />}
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
						selected={selectedId === node.id}
						currentMatch={currentMatchId === node.id}
						expanded={expandedIds.has(node.id)}
						matchKey={keyMatchIds.has(node.id)}
						matchValue={valueMatchIds.has(node.id)}
						diagnostics={diagnosticsByPathId.get(node.id) ?? EMPTY_DIAGNOSTICS}
						showAnchors={showYamlAnchors}
						actions={actions}
						editing={edit?.id === node.id ? edit.field : null}
						onStartEdit={startEdit}
						onFinishEdit={finishEdit}
					/>
				))}
			</div>
		</>
	);
}
