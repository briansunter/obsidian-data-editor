import type { ViewMode } from "../settings";

interface ToolbarProps {
	mode: ViewMode;
	canTree: boolean;
	dirty: boolean;
	canSave: boolean;
	parseOk: boolean;
	formatLabel: string;
	canUndo: boolean;
	canRedo: boolean;
	searchQuery: string;
	searchCount: number;
	searchIndex: number;
	documentCount: number;
	activeDocIndex: number;
	onActiveDocChange: (index: number) => void;
	onModeChange: (mode: ViewMode) => void;
	onSearchChange: (query: string) => void;
	onSearchNext: () => void;
	onSearchPrev: () => void;
	onExpandAll: () => void;
	onCollapseAll: () => void;
	onUndo: () => void;
	onRedo: () => void;
	onSaveNow: () => void;
}

export default function Toolbar(props: ToolbarProps) {
	const {
		mode,
		canTree,
		dirty,
		canSave,
		parseOk,
		formatLabel,
		canUndo,
		canRedo,
		searchQuery,
		searchCount,
		searchIndex,
		documentCount,
		activeDocIndex,
		onActiveDocChange,
		onModeChange,
		onSearchChange,
		onSearchNext,
		onSearchPrev,
		onExpandAll,
		onCollapseAll,
		onUndo,
		onRedo,
		onSaveNow,
	} = props;

	return (
		<div className="data-editor-toolbar">
			<div className="data-editor-toolbar-left">
				<div className="data-editor-mode-switch" role="group" aria-label="View mode">
					<button
						type="button"
						className={mode === "tree" ? "is-active" : ""}
						onClick={() => onModeChange("tree")}
						disabled={!canTree && mode !== "tree"}
						title={canTree ? "Tree mode" : "Tree mode unavailable: fix parse errors"}
					>
						Tree
					</button>
					<button
						type="button"
						className={mode === "source" ? "is-active" : ""}
						onClick={() => onModeChange("source")}
					>
						Source
					</button>
					<button
						type="button"
						className={mode === "split" ? "is-active" : ""}
						onClick={() => onModeChange("split")}
						disabled={!canTree && mode !== "split"}
						title={canTree ? "Split mode" : "Split mode unavailable: fix parse errors"}
					>
						Split
					</button>
				</div>
				<div className="data-editor-toolbar-status">
					{formatLabel} · {dirty ? "unsaved" : "saved"}
					{!parseOk && " · parse error"}
				</div>
				{documentCount > 1 && (
					<div className="data-editor-doc-tabs" role="group" aria-label="YAML documents">
						{Array.from({ length: documentCount }, (_, i) => (
							<button
								key={i}
								type="button"
								className={i === activeDocIndex ? "is-active" : ""}
								onClick={() => onActiveDocChange(i)}
							>
								Doc {i + 1}
							</button>
						))}
					</div>
				)}
			</div>
			<div className="data-editor-toolbar-search">
				<input
					type="search"
					placeholder="Search keys, values, paths"
					value={searchQuery}
					onChange={(e) => onSearchChange(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter") {
							e.preventDefault();
							if (e.shiftKey) onSearchPrev();
							else onSearchNext();
						}
					}}
				/>
				{searchQuery !== "" && (
					<span className="data-editor-search-count">
						{searchCount === 0 ? "0" : `${searchIndex + 1} of ${searchCount}`}
					</span>
				)}
			</div>
			<div className="data-editor-toolbar-actions">
				<button type="button" onClick={onExpandAll} disabled={!canTree}>
					Expand all
				</button>
				<button type="button" onClick={onCollapseAll} disabled={!canTree}>
					Collapse all
				</button>
				<button type="button" onClick={onUndo} disabled={!canUndo}>
					Undo
				</button>
				<button type="button" onClick={onRedo} disabled={!canRedo}>
					Redo
				</button>
				<button type="button" onClick={onSaveNow} disabled={!dirty || !canSave}>
					Save now
				</button>
			</div>
		</div>
	);
}
