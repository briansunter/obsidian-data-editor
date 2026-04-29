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
}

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
	} = props;

	return (
		<div className="data-editor-tree" role="tree" aria-label="Data tree">
			{rows.map((node) => (
				<TreeRow
					key={node.id}
					node={node}
					currentValue={getValueAt(node)}
					selected={selectedId === node.id || currentMatchId === node.id}
					expanded={expandedIds.has(node.id)}
					matchKey={keyMatchIds.has(node.id)}
					matchValue={valueMatchIds.has(node.id)}
					diagnostics={diagnosticsByPathId.get(node.id) ?? []}
					showAnchors={showYamlAnchors}
					onSelect={() => onSelect(node)}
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
