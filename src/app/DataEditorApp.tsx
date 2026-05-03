import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { DataEditorSettings, ViewMode } from "../settings";
import type { DataFormat } from "../view/viewTypes";
import { useAutoSave } from "./useAutoSave";
import { jsonAdapter } from "../adapters/jsonAdapter";
import { yamlAdapter, setActiveDocument } from "../adapters/yamlAdapter";
import type { DataDocumentAdapter, ParsedDocument, SerializeOptions } from "../adapters/DataDocumentAdapter";
import {
	pathAppend,
	pathRoot,
	pathToCanonicalId,
	pathToJsonPointer,
	pathToDotPath,
	ROOT_ID,
	type DataPath,
} from "../model/path";
import { classifyValue, valuePreview, type TreeNode } from "../model/tree";
import type { DataOperation, StructuredValue, StructuredValueType } from "../model/operations";
import Toolbar from "../components/Toolbar";
import TreePane from "../components/TreePane";
import CodeMirrorSource from "../components/CodeMirrorSource";
import DiagnosticsPanel from "../components/DiagnosticsPanel";
import EmptyDocumentPlaceholder from "../components/EmptyDocumentPlaceholder";
import PendingRootEditor from "../components/PendingRootEditor";
import { copyText } from "../utils/clipboard";
import {
	buildSchemaRegistry,
	parseSchemaMappings,
} from "../schema/schemaRegistry";
import { compileSchema, validateAgainstSchema } from "../schema/ajvValidator";
import type { ValidateFunction } from "ajv";
import type { NodeDiagnostic } from "../model/diagnostics";

interface DataEditorAppProps {
	initialSource: string;
	format: DataFormat;
	filePath: string;
	settings: DataEditorSettings;
	loadVaultFile?: (path: string) => Promise<string>;
	onSave: (text: string) => Promise<void>;
}

interface SearchResult {
	keyIds: Set<string>;
	valueIds: Set<string>;
	orderedIds: string[];
	ancestors: Set<string>;
}

const EMPTY_SEARCH: SearchResult = {
	keyIds: new Set(),
	valueIds: new Set(),
	orderedIds: [],
	ancestors: new Set(),
};

function pickAdapter(format: DataFormat): DataDocumentAdapter | null {
	if (format === "json") return jsonAdapter;
	if (format === "yaml") return yamlAdapter;
	return null;
}

function defaultExpandedIds(value: unknown, format: DataFormat, depth: number): Set<string> {
	const ids = new Set<string>([ROOT_ID]);
	const visit = (v: unknown, path: DataPath, d: number): void => {
		if (d >= depth) return;
		const vt = classifyValue(v);
		if (vt !== "object" && vt !== "array") return;
		ids.add(pathToCanonicalId(path));
		if (vt === "array") {
			(v as unknown[]).forEach((child, i) =>
				visit(child, pathAppend(path, { type: "index", index: i }), d + 1),
			);
		} else {
			for (const [k, child] of Object.entries(v as Record<string, unknown>)) {
				visit(child, pathAppend(path, { type: "key", key: k }), d + 1);
			}
		}
	};
	visit(value, pathRoot(format), 0);
	return ids;
}

function findSearchMatches(value: unknown, format: DataFormat, query: string): SearchResult {
	if (query.trim() === "") return EMPTY_SEARCH;
	const q = query.toLowerCase();
	const keyIds = new Set<string>();
	const valueIds = new Set<string>();
	const orderedIds: string[] = [];
	const ancestors = new Set<string>();

	const visit = (v: unknown, path: DataPath, key: string | null, ancestorIds: string[]): void => {
		const id = pathToCanonicalId(path);
		const vt = classifyValue(v);
		const isLeaf = vt !== "object" && vt !== "array";
		const keyHit = key !== null && key.toLowerCase().includes(q);
		const pathStr = pathToJsonPointer(path).toLowerCase();
		const pathHit = pathStr.length > 0 && pathStr.includes(q);
		const valueHit = isLeaf && valuePreview(v, vt).toLowerCase().includes(q);
		if (keyHit || pathHit) keyIds.add(id);
		if (valueHit) valueIds.add(id);
		if (keyHit || valueHit || pathHit) {
			orderedIds.push(id);
			for (const a of ancestorIds) ancestors.add(a);
		}
		if (vt === "array") {
			const nextAncestors = ancestorIds.concat(id);
			(v as unknown[]).forEach((child, i) =>
				visit(child, pathAppend(path, { type: "index", index: i }), null, nextAncestors),
			);
		} else if (vt === "object") {
			const nextAncestors = ancestorIds.concat(id);
			for (const [k, child] of Object.entries(v as Record<string, unknown>)) {
				visit(child, pathAppend(path, { type: "key", key: k }), k, nextAncestors);
			}
		}
	};
	visit(value, pathRoot(format), null, []);
	return { keyIds, valueIds, orderedIds, ancestors };
}

function uniqueObjectKey(parent: Record<string, unknown>, base: string): string {
	if (!Object.prototype.hasOwnProperty.call(parent, base)) return base;
	let i = 2;
	while (Object.prototype.hasOwnProperty.call(parent, `${base}${i}`)) i += 1;
	return `${base}${i}`;
}

export default function DataEditorApp({
	initialSource,
	format,
	filePath,
	settings,
	loadVaultFile,
	onSave,
}: DataEditorAppProps) {
	const adapter = useMemo(() => pickAdapter(format), [format]);

	const serializeOptions = useMemo<SerializeOptions>(
		() => ({
			jsonIndent: settings.jsonIndent === "tab" ? "tab" : settings.jsonIndent,
			jsonTrailingNewline: settings.jsonTrailingNewline,
			jsonSortKeysOnFormat: settings.jsonSortKeysOnFormat,
		}),
		[settings.jsonIndent, settings.jsonTrailingNewline, settings.jsonSortKeysOnFormat],
	);

	const [mode, setMode] = useState<ViewMode>(() => (adapter ? settings.defaultMode : "source"));
	const [source, setSource] = useState(initialSource);
	const [savedSource, setSavedSource] = useState(initialSource);
	const [activeDocIndex, setActiveDocIndex] = useState(0);
	const [parseEpoch, setParseEpoch] = useState(0);
	const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set([ROOT_ID]));
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [searchQuery, setSearchQuery] = useState("");
	const [searchIndex, setSearchIndex] = useState(0);
	const [undoStack, setUndoStack] = useState<string[]>([]);
	const [redoStack, setRedoStack] = useState<string[]>([]);
	const [lastError, setLastError] = useState<string | null>(null);
	const [pendingRootType, setPendingRootType] = useState<"object" | "array" | null>(null);
	const initializedExpanded = useRef(false);

	const { scheduleSave, saveNow, cancel } = useAutoSave({
		enabled: settings.autoSave,
		delayMs: settings.autoSaveDelay,
		onSave: async (text) => {
			await onSave(text);
			setSavedSource(text);
		},
	});

	useEffect(() => {
		setSource(initialSource);
		setSavedSource(initialSource);
		setExpandedIds(new Set([ROOT_ID]));
		setSelectedId(null);
		setUndoStack([]);
		setRedoStack([]);
		setLastError(null);
		setActiveDocIndex(0);
		setPendingRootType(null);
		initializedExpanded.current = false;
		cancel();
	}, [initialSource, cancel]);

	const parseResult = useMemo(() => {
		if (!adapter) return null;
		// parseEpoch is included so we can force a fresh parse (discarding any
		// in-place AST mutations that were rejected by the lossy confirm).
		void parseEpoch;
		const result = adapter.parse(source);
		if (result.document && result.document.format === "yaml" && activeDocIndex !== 0) {
			return { ...result, document: setActiveDocument(result.document, activeDocIndex) };
		}
		return result;
	}, [adapter, source, activeDocIndex, parseEpoch]);
	const document: ParsedDocument | null = parseResult?.document ?? null;
	const parseOk = parseResult?.ok ?? false;
	const parseError = !parseResult?.ok ? parseResult?.diagnostics[0]?.message ?? null : null;
	const canTree = adapter !== null && parseOk;
	const dirty = source !== savedSource;
	const canSave = parseOk || settings.allowSavingInvalidSource;

	useEffect(() => {
		if (initializedExpanded.current) return;
		if (!document || !canTree) return;
		initializedExpanded.current = true;
		setExpandedIds(defaultExpandedIds(document.value, format, settings.defaultExpandDepth));
	}, [document, canTree, format, settings.defaultExpandDepth]);

	const search = useMemo<SearchResult>(
		() => (document ? findSearchMatches(document.value, format, searchQuery) : EMPTY_SEARCH),
		[document, format, searchQuery],
	);

	useEffect(() => {
		if (search.ancestors.size === 0) return;
		setExpandedIds((prev) => {
			let changed = false;
			const next = new Set(prev);
			for (const id of search.ancestors) {
				if (!next.has(id)) {
					next.add(id);
					changed = true;
				}
			}
			return changed ? next : prev;
		});
	}, [search]);

	useEffect(() => {
		if (search.orderedIds.length === 0) {
			if (searchIndex !== 0) setSearchIndex(0);
			return;
		}
		if (searchIndex >= search.orderedIds.length) setSearchIndex(0);
	}, [search.orderedIds, searchIndex]);

	const rows = useMemo<TreeNode[]>(
		() => (adapter && document ? adapter.buildTree(document, expandedIds) : []),
		[adapter, document, expandedIds],
	);

	const currentMatchId = search.orderedIds[searchIndex] ?? null;

	const getValueAt = useCallback(
		(node: TreeNode): unknown => (adapter && document ? adapter.getValue(document, node.path) : undefined),
		[adapter, document],
	);

	const dispatch = useCallback(
		(op: DataOperation) => {
			if (!adapter || !document) {
				setLastError("Cannot edit: parse error");
				return;
			}
			const result = adapter.applyOperation(document, op);
			if (!result.ok) {
				setLastError(result.reason ?? "Operation failed");
				return;
			}
			if (result.lossiness && format === "yaml" && settings.yamlConfirmLossy) {
				// eslint-disable-next-line no-alert
				const proceed = window.confirm(
					`This YAML edit may not preserve formatting:\n\n${result.lossiness.reason}\n\nApply anyway?`,
				);
				if (!proceed) {
					// The adapter mutated the parsed AST in place. Bumping parseEpoch
					// forces useMemo to re-parse from the (unchanged) source, discarding
					// the mutated AST.
					setParseEpoch((e) => e + 1);
					return;
				}
			}
			const { text } = adapter.serialize(result.document, serializeOptions);
			setUndoStack((prev) => [...prev, source]);
			setRedoStack([]);
			setSource(text);
			setLastError(null);
			scheduleSave(text);
		},
		[adapter, document, format, serializeOptions, source, scheduleSave, settings.yamlConfirmLossy],
	);

	const handleSourceChange = useCallback(
		(next: string) => {
			setSource(next);
			if (!adapter) return;
			// Don't auto-save while the source has parse errors unless explicitly allowed.
			// Otherwise the debounced save would overwrite the file with broken content.
			const result = adapter.parse(next);
			if (result.ok || settings.allowSavingInvalidSource) {
				scheduleSave(next);
			} else {
				cancel();
			}
		},
		[adapter, cancel, scheduleSave, settings.allowSavingInvalidSource],
	);

	const handleSaveNow = useCallback(() => {
		if (!canSave) return;
		void saveNow(source);
	}, [canSave, saveNow, source]);

	const handleUndo = useCallback(() => {
		setUndoStack((prev) => {
			if (prev.length === 0) return prev;
			const popped = prev[prev.length - 1] ?? "";
			setRedoStack((r) => [...r, source]);
			setSource(popped);
			scheduleSave(popped);
			return prev.slice(0, -1);
		});
	}, [source, scheduleSave]);

	const handleRedo = useCallback(() => {
		setRedoStack((prev) => {
			if (prev.length === 0) return prev;
			const popped = prev[prev.length - 1] ?? "";
			setUndoStack((u) => [...u, source]);
			setSource(popped);
			scheduleSave(popped);
			return prev.slice(0, -1);
		});
	}, [source, scheduleSave]);

	const handleExpandAll = useCallback(() => {
		if (!document) return;
		const ids = new Set<string>([ROOT_ID]);
		const visit = (v: unknown, path: DataPath): void => {
			const vt = classifyValue(v);
			if (vt !== "object" && vt !== "array") return;
			ids.add(pathToCanonicalId(path));
			if (vt === "array") {
				(v as unknown[]).forEach((child, i) => visit(child, pathAppend(path, { type: "index", index: i })));
			} else {
				for (const [k, child] of Object.entries(v as Record<string, unknown>)) {
					visit(child, pathAppend(path, { type: "key", key: k }));
				}
			}
		};
		visit(document.value, pathRoot(format));
		setExpandedIds(ids);
	}, [document, format]);

	const handleCollapseAll = useCallback(() => {
		setExpandedIds(new Set([ROOT_ID]));
	}, []);

	const handleSelect = useCallback((node: TreeNode) => setSelectedId(node.id), []);

	const handleTreeKeyDown = useCallback(
		(e: KeyboardEvent<HTMLDivElement>) => {
			if (rows.length === 0) return;
			const idx = selectedId ? rows.findIndex((r) => r.id === selectedId) : -1;
			if (e.key === "ArrowDown") {
				e.preventDefault();
				const next = idx < 0 ? 0 : Math.min(rows.length - 1, idx + 1);
				const target = rows[next];
				if (target) setSelectedId(target.id);
			} else if (e.key === "ArrowUp") {
				e.preventDefault();
				const prev = Math.max(0, idx - 1);
				const target = rows[prev];
				if (target) setSelectedId(target.id);
			} else if (e.key === "ArrowRight") {
				if (idx < 0) return;
				const node = rows[idx];
				if (!node) return;
				if (node.expandable && node.childCount > 0 && !expandedIds.has(node.id)) {
					e.preventDefault();
					setExpandedIds((prev) => new Set(prev).add(node.id));
				}
			} else if (e.key === "ArrowLeft") {
				if (idx < 0) return;
				const node = rows[idx];
				if (!node) return;
				if (node.expandable && expandedIds.has(node.id)) {
					e.preventDefault();
					setExpandedIds((prev) => {
						const next = new Set(prev);
						next.delete(node.id);
						return next;
					});
				} else if (node.parentId) {
					e.preventDefault();
					setSelectedId(node.parentId);
				}
			} else if (e.key === "Enter") {
				if (idx < 0) return;
				const node = rows[idx];
				if (!node || !node.expandable || node.childCount === 0) return;
				e.preventDefault();
				setExpandedIds((prev) => {
					const next = new Set(prev);
					if (next.has(node.id)) next.delete(node.id);
					else next.add(node.id);
					return next;
				});
			}
		},
		[rows, selectedId, expandedIds],
	);

	const handleToggleExpand = useCallback((node: TreeNode) => {
		setExpandedIds((prev) => {
			const next = new Set(prev);
			if (next.has(node.id)) next.delete(node.id);
			else next.add(node.id);
			return next;
		});
	}, []);

	const handleCommitValue = useCallback(
		(node: TreeNode, value: unknown) => dispatch({ type: "set-value", path: node.path, value: value as StructuredValue }),
		[dispatch],
	);

	const handleCommitKey = useCallback(
		(node: TreeNode, nextKey: string) => dispatch({ type: "rename-key", path: node.path, nextKey }),
		[dispatch],
	);

	const handleAddChild = useCallback(
		(node: TreeNode) => {
			if (!adapter || !document) return;
			const value = adapter.getValue(document, node.path);
			if (Array.isArray(value)) {
				dispatch({ type: "insert-child", parentPath: node.path, position: "child-end", value: null });
				setExpandedIds((prev) => new Set(prev).add(node.id));
				return;
			}
			if (value !== null && typeof value === "object") {
				const key = uniqueObjectKey(value as Record<string, unknown>, "key");
				dispatch({ type: "insert-child", parentPath: node.path, position: "child-end", key, value: null });
				setExpandedIds((prev) => new Set(prev).add(node.id));
			}
		},
		[adapter, document, dispatch],
	);

	const handleDelete = useCallback(
		(node: TreeNode) => dispatch({ type: "delete-node", path: node.path }),
		[dispatch],
	);

	const handleDuplicate = useCallback(
		(node: TreeNode) => dispatch({ type: "duplicate-node", path: node.path }),
		[dispatch],
	);

	const handleMoveUp = useCallback(
		(node: TreeNode) => dispatch({ type: "move-node", path: node.path, direction: "up" }),
		[dispatch],
	);

	const handleMoveDown = useCallback(
		(node: TreeNode) => dispatch({ type: "move-node", path: node.path, direction: "down" }),
		[dispatch],
	);

	const handleCopyPath = useCallback((node: TreeNode) => {
		void copyText(pathToJsonPointer(node.path) || "/");
	}, []);

	const handleConvertType = useCallback(
		(node: TreeNode, type: StructuredValueType) => {
			dispatch({ type: "convert-node", path: node.path, nextType: type });
		},
		[dispatch],
	);

	const handleSearchNext = useCallback(() => {
		if (search.orderedIds.length === 0) return;
		setSearchIndex((idx) => (idx + 1) % search.orderedIds.length);
	}, [search.orderedIds.length]);

	const handleSearchPrev = useCallback(() => {
		if (search.orderedIds.length === 0) return;
		setSearchIndex((idx) => (idx - 1 + search.orderedIds.length) % search.orderedIds.length);
	}, [search.orderedIds.length]);

	const handleModeChange = useCallback(
		(next: ViewMode) => {
			if ((next === "tree" || next === "split") && !canTree) return;
			setMode(next);
		},
		[canTree],
	);

	useEffect(() => {
		if ((mode === "tree" || mode === "split") && !canTree) setMode("source");
	}, [mode, canTree]);

	const parserDiagnostics = useMemo<NodeDiagnostic[]>(
		() => (parseResult?.diagnostics ?? []).filter((d) => d.source === "parser"),
		[parseResult],
	);

	const editorIndent = useMemo(() => {
		if (format !== "json") return "  ";
		if (settings.jsonIndent === "tab") return "\t";
		return " ".repeat(settings.jsonIndent);
	}, [format, settings.jsonIndent]);

	const handleFormat = useCallback(() => {
		if (!adapter || !document) return;
		const { text } = adapter.serialize(document, serializeOptions);
		if (text === source) return;
		setUndoStack((prev) => [...prev, source]);
		setRedoStack([]);
		setSource(text);
		scheduleSave(text);
	}, [adapter, document, serializeOptions, source, scheduleSave]);

	const documentCount = parseResult?.document?.documentCount ?? 1;
	useEffect(() => {
		if (activeDocIndex >= documentCount) setActiveDocIndex(0);
	}, [activeDocIndex, documentCount]);

	const [schemaValidator, setSchemaValidator] = useState<ValidateFunction | null>(null);
	const [schemaError, setSchemaError] = useState<string | null>(null);

	useEffect(() => {
		if (!settings.schemaValidationEnabled || !loadVaultFile) {
			setSchemaValidator(null);
			setSchemaError(null);
			return;
		}
		const registry = buildSchemaRegistry(parseSchemaMappings(settings.schemaMappingsRaw));
		const path = registry.findSchemaPath(filePath);
		if (!path) {
			setSchemaValidator(null);
			setSchemaError(null);
			return;
		}
		let cancelled = false;
		void (async () => {
			try {
				const text = await loadVaultFile(path);
				if (cancelled) return;
				const v = compileSchema(path, text);
				if (!v) {
					setSchemaValidator(null);
					setSchemaError(`Could not compile schema at ${path}`);
					return;
				}
				setSchemaValidator(() => v);
				setSchemaError(null);
			} catch (error) {
				if (cancelled) return;
				setSchemaValidator(null);
				setSchemaError(`Failed to load schema: ${error instanceof Error ? error.message : String(error)}`);
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [settings.schemaValidationEnabled, settings.schemaMappingsRaw, filePath, loadVaultFile]);

	const schemaDiagnostics = useMemo<NodeDiagnostic[]>(() => {
		if (!schemaValidator || !document) return [];
		return validateAgainstSchema(schemaValidator, document.value, format);
	}, [schemaValidator, document, format]);

	const allDiagnostics = useMemo<NodeDiagnostic[]>(
		() => [...(parseResult?.diagnostics ?? []), ...schemaDiagnostics],
		[parseResult, schemaDiagnostics],
	);

	const diagnosticsByPathId = useMemo(() => {
		const map = new Map<string, NodeDiagnostic[]>();
		for (const d of allDiagnostics) {
			if (!d.path) continue;
			const id = pathToCanonicalId(d.path);
			const list = map.get(id);
			if (list) list.push(d);
			else map.set(id, [d]);
		}
		return map;
	}, [allDiagnostics]);

	const formatLabel = format.toUpperCase();
	const statusMessage = parseOk
		? `Valid ${formatLabel}`
		: `Parse error: ${parseError ?? "unknown"}`;
	const largeFile = source.length > settings.largeFileWarningBytes;
	const isEmptyDocument =
		canTree &&
		document !== null &&
		source.trim() === "" &&
		(document.value === null || document.value === undefined);

	const handleCreateRoot = useCallback(
		(type: StructuredValueType, value: StructuredValue) => {
			// For YAML, defer materializing an empty root container — the yaml
			// emitter writes empty maps/seqs as flow style (`{}` / `[]`), which
			// reads as JSON. Track the chosen type and create the container with
			// the user's first child instead.
			if (format === "yaml") {
				if (type === "object" && value !== null && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0) {
					setPendingRootType("object");
					return;
				}
				if (type === "array" && Array.isArray(value) && value.length === 0) {
					setPendingRootType("array");
					return;
				}
			}
			dispatch({ type: "set-value", path: { format, segments: [] }, value });
		},
		[dispatch, format],
	);

	const handleMaterializeRoot = useCallback(
		(firstKey?: string) => {
			if (pendingRootType === "object") {
				const k = firstKey && firstKey.length > 0 ? firstKey : "key";
				dispatch({ type: "set-value", path: { format, segments: [] }, value: { [k]: null } });
			} else if (pendingRootType === "array") {
				dispatch({ type: "set-value", path: { format, segments: [] }, value: [null] });
			}
			setPendingRootType(null);
		},
		[pendingRootType, dispatch, format],
	);

	const handleCancelPendingRoot = useCallback(() => {
		setPendingRootType(null);
	}, []);

	return (
		<div className="data-editor-container">
			<Toolbar
				mode={mode}
				canTree={canTree}
				dirty={dirty}
				canSave={canSave}
				parseOk={parseOk}
				formatLabel={formatLabel}
				canUndo={undoStack.length > 0}
				canRedo={redoStack.length > 0}
				searchQuery={searchQuery}
				searchCount={search.orderedIds.length}
				searchIndex={searchIndex}
				documentCount={documentCount}
				activeDocIndex={activeDocIndex}
				onActiveDocChange={(i) => {
					setActiveDocIndex(i);
					setExpandedIds(new Set([ROOT_ID]));
					setSelectedId(null);
					initializedExpanded.current = false;
				}}
				onModeChange={handleModeChange}
				onSearchChange={(q) => {
					setSearchQuery(q);
					setSearchIndex(0);
				}}
				onSearchNext={handleSearchNext}
				onSearchPrev={handleSearchPrev}
				onExpandAll={handleExpandAll}
				onCollapseAll={handleCollapseAll}
				onUndo={handleUndo}
				onRedo={handleRedo}
				onSaveNow={handleSaveNow}
				onFormat={handleFormat}
				canFormat={parseOk && document !== null}
			/>
			<div className={`data-editor-body data-editor-body-${mode}`}>
				{(mode === "tree" || mode === "split") && canTree && isEmptyDocument && pendingRootType === null && (
					<div className="data-editor-tree-wrapper">
						<EmptyDocumentPlaceholder formatLabel={formatLabel} onCreate={handleCreateRoot} />
					</div>
				)}
				{(mode === "tree" || mode === "split") && canTree && isEmptyDocument && pendingRootType !== null && (
					<div className="data-editor-tree-wrapper">
						<PendingRootEditor
							rootType={pendingRootType}
							onMaterialize={handleMaterializeRoot}
							onCancel={handleCancelPendingRoot}
						/>
					</div>
				)}
				{(mode === "tree" || mode === "split") && canTree && !isEmptyDocument && (
					<div
						className="data-editor-tree-wrapper"
						tabIndex={0}
						onKeyDown={handleTreeKeyDown}
					>
						<TreePane
							rows={rows}
							selectedId={selectedId}
							expandedIds={expandedIds}
							keyMatchIds={search.keyIds}
							valueMatchIds={search.valueIds}
							currentMatchId={currentMatchId}
							diagnosticsByPathId={diagnosticsByPathId}
							showYamlAnchors={settings.yamlShowAnchors}
							getValueAt={getValueAt}
							onSelect={handleSelect}
							onToggleExpand={handleToggleExpand}
							onCommitValue={handleCommitValue}
							onCommitKey={handleCommitKey}
							onAddChild={handleAddChild}
							onDelete={handleDelete}
							onDuplicate={handleDuplicate}
							onMoveUp={handleMoveUp}
							onMoveDown={handleMoveDown}
							onCopyPath={handleCopyPath}
							onConvertType={handleConvertType}
						/>
					</div>
				)}
				{(mode === "source" || mode === "split") && (
					<div className="data-editor-source-wrapper">
						<CodeMirrorSource
							value={source}
							format={format}
							indentString={editorIndent}
							lineWrapping={settings.sourceWrap}
							diagnostics={parserDiagnostics}
							onChange={handleSourceChange}
						/>
					</div>
				)}
			</div>
			<DiagnosticsPanel
				diagnostics={allDiagnostics}
				onSelect={(d) => {
					if (!d.path) return;
					const id = pathToCanonicalId(d.path);
					const ancestors: string[] = [ROOT_ID];
					for (let i = 1; i < d.path.segments.length; i++) {
						ancestors.push(
							pathToCanonicalId({ format: d.path.format, segments: d.path.segments.slice(0, i) }),
						);
					}
					setExpandedIds((prev) => {
						const next = new Set(prev);
						for (const a of ancestors) next.add(a);
						return next;
					});
					setSelectedId(id);
				}}
			/>
			<div className={`data-editor-status-bar${parseOk ? "" : " data-editor-status-bar-error"}`}>
				<span>
					{lastError ?? schemaError ?? statusMessage}
					{allDiagnostics.length > 0 && ` · ${allDiagnostics.length} diagnostic${allDiagnostics.length === 1 ? "" : "s"}`}
					{largeFile && ` · large file (${Math.round(source.length / 1024)}KB)`}
				</span>
				<span className="data-editor-status-meta">
					{selectedId && <span>{selectedIdToLabel(selectedId, rows)}</span>}
					{` · ${source.length} chars`}
				</span>
			</div>
		</div>
	);
}

function selectedIdToLabel(id: string, rows: TreeNode[]): string {
	const row = rows.find((r) => r.id === id);
	if (!row) return "";
	const pointer = pathToJsonPointer(row.path);
	const dot = pathToDotPath(row.path);
	if (pointer === "" || pointer === "/") return dot;
	return pointer;
}
