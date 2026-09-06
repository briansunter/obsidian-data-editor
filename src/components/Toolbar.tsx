import { useEffect, useRef, type ReactNode } from "react";
import { setIcon } from "obsidian";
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
	searchPartial?: boolean;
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
	onFormat: () => void;
	canFormat: boolean;
}

interface ToolbarButtonProps {
	icon: string;
	label?: string;
	title?: string;
	disabled?: boolean;
	onClick: () => void;
	className?: string;
}

function ToolbarButton({ icon, label, title, disabled, onClick, className }: ToolbarButtonProps) {
	const iconRef = useRef<HTMLSpanElement | null>(null);
	useEffect(() => {
		const el = iconRef.current;
		if (!el) return;
		el.innerHTML = "";
		setIcon(el as unknown as HTMLElement, icon);
	}, [icon]);
	return (
		<button
			type="button"
			onClick={onClick}
			disabled={disabled}
			className={className}
			title={title ?? label}
			aria-label={title ?? label}
		>
			<span ref={iconRef} aria-hidden="true" />
			{label && <span>{label}</span>}
		</button>
	);
}

interface IconAdornmentProps {
	icon: string;
	className?: string;
	children?: ReactNode;
}

function IconAdornment({ icon, className }: IconAdornmentProps) {
	const ref = useRef<HTMLSpanElement | null>(null);
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		el.innerHTML = "";
		setIcon(el as unknown as HTMLElement, icon);
	}, [icon]);
	return <span ref={ref} className={className} aria-hidden="true" />;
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
		searchPartial,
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
		onFormat,
		canFormat,
	} = props;

	const statusDotClass = !parseOk
		? "data-editor-status-dot-error"
		: dirty
			? "data-editor-status-dot-dirty"
			: "data-editor-status-dot-saved";
	const statusText = !parseOk ? "parse error" : dirty ? "unsaved" : "saved";

	return (
		<div className="data-editor-toolbar">
			<div className="data-editor-toolbar-left">
				<div className="data-editor-mode-switch" role="group" aria-label="View mode">
					<button
						type="button"
						className={mode === "tree" ? "is-active" : ""}
						onClick={() => onModeChange("tree")}
						disabled={!canTree && mode !== "tree"}
						title={canTree ? "Tree mode" : "Tree mode unavailable for this document"}
						aria-pressed={mode === "tree"}
					>
						Tree
					</button>
					<button
						type="button"
						className={mode === "source" ? "is-active" : ""}
						onClick={() => onModeChange("source")}
						aria-pressed={mode === "source"}
					>
						Source
					</button>
					<button
						type="button"
						className={mode === "split" ? "is-active" : ""}
						onClick={() => onModeChange("split")}
						disabled={!canTree && mode !== "split"}
						title={canTree ? "Split mode" : "Split mode unavailable for this document"}
						aria-pressed={mode === "split"}
					>
						Split
					</button>
				</div>
				<span className="data-editor-toolbar-sep" aria-hidden="true" />
				<div className="data-editor-toolbar-status" title={`${formatLabel} · ${statusText}`}>
					<span className={`data-editor-status-dot ${statusDotClass}`} aria-hidden="true" />
					<span>{formatLabel}</span>
					<span>·</span>
					<span>{statusText}</span>
				</div>
				{documentCount > 1 && (
					<>
						<span className="data-editor-toolbar-sep" aria-hidden="true" />
						<div className="data-editor-doc-tabs" role="tablist" aria-label="YAML documents">
							{Array.from({ length: documentCount }, (_, i) => (
								<button
									key={i}
									type="button"
									role="tab"
									className={i === activeDocIndex ? "is-active" : ""}
									onClick={() => onActiveDocChange(i)}
									aria-selected={i === activeDocIndex}
								>
									Doc {i + 1}
								</button>
							))}
						</div>
					</>
				)}
			</div>
			<div className="data-editor-toolbar-search">
				<div className="data-editor-search-wrapper">
					<IconAdornment icon="search" className="data-editor-search-icon" />
					<input
						type="search"
						placeholder="Search keys, values, paths"
						aria-label="Search keys, values, and paths"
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
				</div>
				{searchQuery !== "" && (
					<span
						className="data-editor-search-count"
						aria-live="polite"
						aria-atomic="true"
						title={searchPartial ? "Search stopped at the expansion budget; results may be partial" : undefined}
					>
						{searchCount === 0 ? "0" : `${searchIndex + 1} of ${searchCount}${searchPartial ? "+" : ""}`}
					</span>
				)}
				<div className="data-editor-search-nav">
					<ToolbarButton
						icon="chevron-up"
						title="Previous search result"
						onClick={onSearchPrev}
						disabled={searchCount === 0}
					/>
					<ToolbarButton
						icon="chevron-down"
						title="Next search result"
						onClick={onSearchNext}
						disabled={searchCount === 0}
					/>
				</div>
			</div>
			<div className="data-editor-toolbar-actions">
				<ToolbarButton
					icon="chevrons-down"
					label="Expand all"
					onClick={onExpandAll}
					disabled={!canTree}
				/>
				<ToolbarButton
					icon="chevrons-up"
					label="Collapse all"
					onClick={onCollapseAll}
					disabled={!canTree}
				/>
				<span className="data-editor-toolbar-sep" aria-hidden="true" />
				<ToolbarButton icon="undo-2" label="Undo" onClick={onUndo} disabled={!canUndo} />
				<ToolbarButton icon="redo-2" label="Redo" onClick={onRedo} disabled={!canRedo} />
				<span className="data-editor-toolbar-sep" aria-hidden="true" />
				<ToolbarButton
					icon="wand-2"
					label="Format"
					title="Reformat source"
					onClick={onFormat}
					disabled={!canFormat}
				/>
				<ToolbarButton
					icon="save"
					label="Save now"
					onClick={onSaveNow}
					disabled={!dirty || !canSave}
				/>
			</div>
		</div>
	);
}
