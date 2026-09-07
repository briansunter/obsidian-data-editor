import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { DataEditorSettings, ViewMode } from "../settings";
import type { DataFormat } from "../view/viewTypes";
import { useAutoSave } from "./useAutoSave";
import { jsonAdapter } from "../adapters/jsonAdapter";
import { yamlAdapter } from "../adapters/yamlAdapter";
import type { DataDocumentAdapter, ParsedDocument, SerializeOptions } from "../adapters/DataDocumentAdapter";
import {
	pathToCanonicalId,
	pathToJsonPointer,
	pathToDotPath,
	ROOT_ID,
} from "../model/path";
import type { TreeNode } from "../model/tree";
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
	parseSchemaMappingsWithDiagnostics,
} from "../schema/schemaRegistry";
import { createDiagnostic } from "../model/diagnostics";
import { compileSchema, validateAgainstSchema } from "../schema/ajvValidator";
import type { ValidateFunction } from "ajv";
import type { NodeDiagnostic } from "../model/diagnostics";
import {
	prepareDocumentOperation,
	prepareDocumentSerialization,
} from "./documentOperations";
import type { CloseResult, PrepareUnloadFn } from "./closeOutcome";
import {
	clearRecoveryForText,
	discardRecoveryRecord,
	findActionableRecovery,
} from "./recoveryStore";
import { nextSavedBaseline, prepareSessionUnload } from "./sessionClose";
import {
	allExpandedIds,
	allExpandedIdsWithBudget,
	defaultExpandedIds,
	EMPTY_SEARCH,
	findSearchMatches,
	resolveRevealAnchor,
	shouldGroupSourceEdit,
	uniqueObjectKey,
	type HistoryEditMeta,
	type SearchResult,
} from "./treeState";

interface DataEditorAppProps {
	initialSource: string;
	format: DataFormat;
	filePath: string;
	settings: DataEditorSettings;
	loadVaultFile?: (path: string) => Promise<string>;
	watchVaultFile?: (path: string, listener: () => void) => () => void;
	onSave: (text: string) => Promise<void>;
	onPrepareUnload?: (prepare: PrepareUnloadFn | null) => void;
}

function pickAdapter(format: DataFormat): DataDocumentAdapter | null {
	if (format === "json") return jsonAdapter;
	if (format === "yaml") return yamlAdapter;
	return null;
}

const MAX_UNDO_ENTRIES = 100;
const MAX_UNDO_BYTES = 5 * 1024 * 1024;

/** Bounded history: count cap + byte budget so huge docs can't grow memory unbounded. */
function pushBoundedUndo(stack: string[], entry: string): string[] {
	const next = [...stack, entry];
	while (next.length > MAX_UNDO_ENTRIES) next.shift();
	let bytes = next.reduce((sum, s) => sum + s.length * 2, 0);
	while (next.length > 1 && bytes > MAX_UNDO_BYTES) {
		const removed = next.shift();
		bytes -= (removed?.length ?? 0) * 2;
	}
	return next;
}

export function byteLengthUtf8(text: string): number {
	try {
		return new TextEncoder().encode(text).length;
	} catch {
		return text.length;
	}
}

function makeSessionId(): string {
	return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export default function DataEditorApp({
	initialSource,
	format,
	filePath,
	settings,
	loadVaultFile,
	watchVaultFile,
	onSave,
	onPrepareUnload,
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
	const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set([ROOT_ID]));
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [searchQuery, setSearchQuery] = useState("");
	const [searchIndex, setSearchIndex] = useState(0);
	const [undoStack, setUndoStack] = useState<string[]>([]);
	const [redoStack, setRedoStack] = useState<string[]>([]);
	const [lastError, setLastError] = useState<string | null>(null);
	const [saveError, setSaveError] = useState<string | null>(null);
	const [operationDiagnostics, setOperationDiagnostics] = useState<NodeDiagnostic[]>([]);
	const [sourceRevealRequest, setSourceRevealRequest] = useState<{
		id: number;
		location: NonNullable<NodeDiagnostic["location"]>;
	} | null>(null);
	const nextRevealRequestId = useRef(0);
	const [pendingRootType, setPendingRootType] = useState<"object" | "array" | null>(null);
	const [recoveryNotice, setRecoveryNotice] = useState<{
		source: string;
		reason: string;
		savedAt: number;
		sessionId: string;
		rev: string;
	} | null>(null);

	const showRecoveryNotice = useCallback(
		(record: { source: string; reason: string; savedAt: number; sessionId: string; rev: string }) => {
			setRecoveryNotice({
				source: record.source,
				reason: record.reason,
				savedAt: record.savedAt,
				sessionId: record.sessionId,
				rev: record.rev,
			});
		},
		[],
	);

	/** Offer the newest draft that differs from the displayed source. */
	const advanceRecoveryNotice = useCallback(() => {
		try {
			const next = findActionableRecovery(filePath, sourceRef.current);
			if (next) showRecoveryNotice(next);
			else setRecoveryNotice(null);
		} catch {
			setRecoveryNotice(null);
		}
	}, [filePath, showRecoveryNotice]);
	const initializedExpanded = useRef(false);
	const lastHistoryEditRef = useRef<HistoryEditMeta | null>(null);
	const revisionRef = useRef(0);
	const sessionIdRef = useRef<string | null>(null);
	if (sessionIdRef.current === null) sessionIdRef.current = makeSessionId();
	const sourceRef = useRef(initialSource);
	const savedSourceRef = useRef(initialSource);
	sourceRef.current = source;
	savedSourceRef.current = savedSource;

	const { scheduleSave, saveNow, cancel, flush } = useAutoSave({
		enabled: settings.autoSave,
		delayMs: settings.autoSaveDelay,
		onSave: async (text) => {
			// Route every persistence request through the coordinator. The
			// acknowledged baseline is always what actually reached disk —
			// even when the editor has since moved on (e.g. a slow save
			// overtaken by an undo). The editor then stays dirty instead of
			// reporting clean while disk holds a different version.
			await onSave(text);
			const baseline = nextSavedBaseline(savedSourceRef.current, text);
			savedSourceRef.current = baseline;
			setSavedSource(baseline);
			// Only recovery records matching the persisted content are
			// obsolete; another pane's divergent draft must survive.
			clearRecoveryForText(filePath, text);
			setSaveError(null);
		},
		onError: (error) => {
			setSaveError(`Save failed: ${error instanceof Error ? error.message : String(error)}`);
		},
	});

	useEffect(() => {
		setSource(initialSource);
		setSavedSource(initialSource);
		sourceRef.current = initialSource;
		savedSourceRef.current = initialSource;
		revisionRef.current += 1;
		setExpandedIds(new Set([ROOT_ID]));
		setSelectedId(null);
		setUndoStack([]);
		setRedoStack([]);
		setLastError(null);
		setSaveError(null);
		setOperationDiagnostics([]);
		setSourceRevealRequest(null);
		setActiveDocIndex(0);
		setPendingRootType(null);
		initializedExpanded.current = false;
		lastHistoryEditRef.current = null;
		cancel();
		// Surface a recovery copy left by a previous interrupted close,
		// so the draft is recoverable instead of silently gone. Skips the
		// newest record when it merely matches the displayed source so an
		// older divergent draft is still offered.
		try {
			const recovered = findActionableRecovery(filePath, initialSource);
			if (recovered) {
				showRecoveryNotice(recovered);
			} else {
				setRecoveryNotice(null);
			}
		} catch {
			setRecoveryNotice(null);
		}
	}, [initialSource, filePath, cancel, showRecoveryNotice]);

	const parseResult = useMemo(() => {
		if (!adapter) return null;
		const result = adapter.parse(source);
		if (result.document && activeDocIndex !== 0) {
			return { ...result, document: adapter.selectDocument(result.document, activeDocIndex) };
		}
		return result;
	}, [adapter, source, activeDocIndex]);
	const document: ParsedDocument | null = parseResult?.document ?? null;
	const parseOk = parseResult?.ok ?? false;
	const parseError = !parseResult?.ok ? parseResult?.diagnostics[0]?.message ?? null : null;
	const canTree = adapter !== null && parseOk && document?.treeSupported !== false;
	const dirty = source !== savedSource;
	const canSave = parseOk || settings.allowSavingInvalidSource;
	// Validity of the exact candidate text, evaluated after the close flush
	// so it can never describe a different revision than the saved source.
	const canPersistSource = useCallback(
		(candidate: string): boolean => {
			if (settings.allowSavingInvalidSource) return true;
			if (!adapter) return false;
			return adapter.parse(candidate).ok;
		},
		[adapter, settings.allowSavingInvalidSource],
	);
	const prepareUnload = useCallback(
		(): Promise<CloseResult> =>
			prepareSessionUnload({
				filePath,
				sessionId: sessionIdRef.current ?? makeSessionId(),
				canPersistSource,
				getRevision: () => revisionRef.current,
				getCurrentSource: () => sourceRef.current,
				getSavedSource: () => savedSourceRef.current,
				// Single persistence path: close-time writes go through the
				// coordinator-backed flush/saveNow and share ordering/ack
				// semantics with autosaves instead of bypassing them.
				flush,
				saveNow,
			}),
		[canPersistSource, filePath, flush, saveNow],
	);

	useEffect(() => {
		onPrepareUnload?.(prepareUnload);
		return () => onPrepareUnload?.(null);
	}, [onPrepareUnload, prepareUnload]);

	useEffect(() => {
		if (!canSave) cancel();
	}, [canSave, cancel]);

	useEffect(() => {
		if (initializedExpanded.current) return;
		if (!document || !canTree) return;
		initializedExpanded.current = true;
		setExpandedIds(defaultExpandedIds(document.value, format, settings.defaultExpandDepth));
	}, [document, canTree, format, settings.defaultExpandDepth]);

	const searchExpansion = useMemo(() => {
		if (!adapter || !document || !canTree || searchQuery.trim() === "") return null;
		return allExpandedIdsWithBudget(document.value, format);
	}, [adapter, canTree, document, format, searchQuery]);

	const searchRows = useMemo<TreeNode[]>(() => {
		if (!adapter || !document || !searchExpansion) return [];
		return adapter.buildTree(document, searchExpansion.ids);
	}, [adapter, document, searchExpansion]);

	const search = useMemo<SearchResult>(() => {
		if (searchRows.length === 0) return EMPTY_SEARCH;
		const result = findSearchMatches(searchRows, searchQuery);
		if (searchExpansion?.truncated) return { ...result, partial: true };
		return result;
	}, [searchRows, searchQuery, searchExpansion]);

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

	useEffect(() => {
		if (selectedId !== null && !rows.some((row) => row.id === selectedId)) {
			setSelectedId(null);
		}
	}, [rows, selectedId]);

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
			const prepared = prepareDocumentOperation({
				adapter,
				document,
				operation: op,
				// Tree edits preserve key order; alphabetical sorting applies
				// only on explicit Format (see handleFormat).
				serializeOptions: { ...serializeOptions, jsonSortKeysOnFormat: false },
			});
			if (!prepared.ok) {
				setOperationDiagnostics(prepared.diagnostics);
				setLastError(prepared.reason);
				return;
			}
			if (prepared.lossiness?.level === "error") {
				setOperationDiagnostics(prepared.diagnostics);
				setLastError(prepared.lossiness.reason);
				return;
			}
			if (prepared.lossiness && format === "yaml" && settings.yamlConfirmLossy) {
				// eslint-disable-next-line no-alert
				const proceed = window.confirm(
					`This YAML edit may not preserve formatting:\n\n${prepared.lossiness.reason}\n\nApply anyway?`,
				);
				if (!proceed) {
					return;
				}
			}
			if (prepared.text === source) {
				setOperationDiagnostics(prepared.diagnostics);
				setLastError(null);
				return;
			}
			setUndoStack((prev) => pushBoundedUndo(prev, source));
			lastHistoryEditRef.current = { kind: "structured", at: Date.now() };
			setRedoStack([]);
			revisionRef.current += 1;
			setSource(prepared.text);
			setOperationDiagnostics(prepared.diagnostics);
			setLastError(null);
			scheduleSave(prepared.text);
		},
		[adapter, document, format, serializeOptions, source, scheduleSave, settings.yamlConfirmLossy],
	);

	const scheduleIfSavable = useCallback(
		(next: string) => {
			if (!adapter) return;
			const result = adapter.parse(next);
			if (result.ok || settings.allowSavingInvalidSource) scheduleSave(next);
			else cancel();
		},
		[adapter, cancel, scheduleSave, settings.allowSavingInvalidSource],
	);

	const handleSourceChange = useCallback(
		(next: string) => {
			// Keep one coherent linear history across tree + source edits so
			// toolbar undo never silently drops an intervening source edit.
			// Consecutive keystrokes within the grouping window form a single
			// undo transaction instead of one entry per character. The
			// grouping decision is made eagerly here: state updaters run at
			// flush time, by which the meta below already describes this
			// edit rather than the previous push.
			const now = Date.now();
			const grouped = shouldGroupSourceEdit(lastHistoryEditRef.current, now);
			if (!grouped) {
				setUndoStack((prev) => {
					if (prev.length > 0 && prev[prev.length - 1] === sourceRef.current) return prev;
					return pushBoundedUndo(prev, sourceRef.current);
				});
			}
			lastHistoryEditRef.current = { kind: "source", at: now };
			revisionRef.current += 1;
			setSource(next);
			setRedoStack([]);
			setOperationDiagnostics([]);
			setLastError(null);
			scheduleIfSavable(next);
		},
		[scheduleIfSavable],
	);

	const handleSaveNow = useCallback(() => {
		if (!canSave) return;
		// saveNow reports failures via onError and rethrows for close
		// preparation; the toolbar path has nothing further to do with them.
		void saveNow(source).catch(() => undefined);
	}, [canSave, saveNow, source]);

	const handleUndo = useCallback(() => {
		if (undoStack.length === 0) return;
		const popped = undoStack[undoStack.length - 1] ?? "";
		setUndoStack(undoStack.slice(0, -1));
		// The new undo top has unknown origin; a following burst must start
		// a fresh transaction rather than grouping with a popped entry.
		lastHistoryEditRef.current = null;
		setRedoStack((previous) => pushBoundedUndo(previous, source));
		revisionRef.current += 1;
		setSource(popped);
		setOperationDiagnostics([]);
		setLastError(null);
		scheduleIfSavable(popped);
	}, [source, scheduleIfSavable, undoStack]);

	const handleRedo = useCallback(() => {
		if (redoStack.length === 0) return;
		const popped = redoStack[redoStack.length - 1] ?? "";
		setRedoStack(redoStack.slice(0, -1));
		setUndoStack((previous) => pushBoundedUndo(previous, source));
		lastHistoryEditRef.current = { kind: "structured", at: Date.now() };
		revisionRef.current += 1;
		setSource(popped);
		setOperationDiagnostics([]);
		setLastError(null);
		scheduleIfSavable(popped);
	}, [redoStack, source, scheduleIfSavable]);

	const handleExpandAll = useCallback(() => {
		if (!document) return;
		setExpandedIds(allExpandedIds(document.value, format));
	}, [document, format]);

	const handleCollapseAll = useCallback(() => {
		setExpandedIds(new Set([ROOT_ID]));
	}, []);

	const [navOrigin, setNavOrigin] = useState<"search" | "select">("select");

	const handleSelect = useCallback((node: TreeNode) => {
		setNavOrigin("select");
		setSelectedId(node.id);
	}, []);

	const handleTreeKeyDown = useCallback(
		(e: KeyboardEvent<HTMLDivElement>) => {
			if (rows.length === 0) return;
			const idx = selectedId ? rows.findIndex((r) => r.id === selectedId) : -1;
			if (e.key === "ArrowDown") {
				e.preventDefault();
				const next = idx < 0 ? 0 : Math.min(rows.length - 1, idx + 1);
				const target = rows[next];
				if (target) {
					setNavOrigin("select");
					setSelectedId(target.id);
				}
			} else if (e.key === "ArrowUp") {
				e.preventDefault();
				const prev = Math.max(0, idx - 1);
				const target = rows[prev];
				if (target) {
					setNavOrigin("select");
					setSelectedId(target.id);
				}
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
		// Copy the pointer exactly: root is "" (RFC 6901), distinct from "/"
		// which addresses the empty-string member name.
		void copyText(pathToJsonPointer(node.path));
	}, []);

	const handleConvertType = useCallback(
		(node: TreeNode, type: StructuredValueType) => {
			dispatch({ type: "convert-node", path: node.path, nextType: type });
		},
		[dispatch],
	);

	const handleSearchNext = useCallback(() => {
		if (search.orderedIds.length === 0) return;
		setNavOrigin("search");
		setSearchIndex((idx) => (idx + 1) % search.orderedIds.length);
	}, [search.orderedIds.length]);

	const handleSearchPrev = useCallback(() => {
		if (search.orderedIds.length === 0) return;
		setNavOrigin("search");
		setSearchIndex((idx) => (idx - 1 + search.orderedIds.length) % search.orderedIds.length);
	}, [search.orderedIds.length]);

	const revealAnchor = resolveRevealAnchor(navOrigin, selectedId, currentMatchId);

	const handleModeChange = useCallback(
		(next: ViewMode) => {
			if ((next === "tree" || next === "split") && !canTree) return;
			setMode(next);
		},
		[canTree],
	);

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
		const prepared = prepareDocumentSerialization({ adapter, document, serializeOptions });
		if (!prepared.ok) {
			setOperationDiagnostics(prepared.diagnostics);
			setLastError(prepared.reason);
			return;
		}
		if (prepared.text === source) return;
		setUndoStack((prev) => pushBoundedUndo(prev, source));
		lastHistoryEditRef.current = { kind: "structured", at: Date.now() };
		setRedoStack([]);
		revisionRef.current += 1;
		setSource(prepared.text);
		setOperationDiagnostics(prepared.diagnostics);
		setLastError(null);
		scheduleSave(prepared.text);
	}, [adapter, document, serializeOptions, source, scheduleSave]);

	const documentCount = parseResult?.document?.documentCount ?? 1;
	useEffect(() => {
		if (activeDocIndex >= documentCount) setActiveDocIndex(0);
	}, [activeDocIndex, documentCount]);

	const [schemaValidator, setSchemaValidator] = useState<ValidateFunction | null>(null);
	const [schemaError, setSchemaError] = useState<string | null>(null);
	const [schemaPath, setSchemaPath] = useState<string | null>(null);
	const [mappingDiagnostics, setMappingDiagnostics] = useState<NodeDiagnostic[]>([]);
	// Bumped on window focus so an externally edited schema file is reloaded
	// instead of validating indefinitely against a stale cached validator.
	const [schemaReloadToken, setSchemaReloadToken] = useState(0);

	useEffect(() => {
		if (typeof window === "undefined" || typeof window.addEventListener !== "function") {
			return;
		}
		const onFocus = () => setSchemaReloadToken((t) => t + 1);
		window.addEventListener("focus", onFocus);
		return () => window.removeEventListener("focus", onFocus);
	}, []);

	useEffect(() => {
		if (!settings.schemaValidationEnabled || !loadVaultFile) {
			setSchemaValidator(null);
			setSchemaError(null);
			setSchemaPath(null);
			setMappingDiagnostics([]);
			return;
		}
		const parsed = parseSchemaMappingsWithDiagnostics(settings.schemaMappingsRaw);
		setMappingDiagnostics(
			parsed.diagnostics.map((message) =>
				createDiagnostic({ severity: "warning", source: "semantic", message }),
			),
		);
		const registry = buildSchemaRegistry(parsed.mappings);
		const path = registry.findSchemaPath(filePath);
		setSchemaPath(path);
		if (!path) {
			setSchemaValidator(null);
			setSchemaError(parsed.diagnostics.length > 0 ? parsed.diagnostics[0] ?? null : null);
			return;
		}
		// Do not validate against the previous Mapping while the replacement
		// schema is still loading.
		setSchemaValidator(null);
		setSchemaError(null);
		let cancelled = false;
		void (async () => {
			try {
				const text = await loadVaultFile(path);
				if (cancelled) return;
				const v = compileSchema(path, text);
				if (!v) {
					setSchemaValidator(null);
					setSchemaError(
						`Could not compile schema at ${path} (unsupported $async schema or invalid JSON)`,
					);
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
	}, [settings.schemaValidationEnabled, settings.schemaMappingsRaw, filePath, loadVaultFile, schemaReloadToken]);

	useEffect(() => {
		// Vault-event invalidation: a mapped schema edited in another pane
		// (same window, no focus change) must still refresh the validator.
		if (!settings.schemaValidationEnabled || !watchVaultFile || !schemaPath) return;
		return watchVaultFile(schemaPath, () => setSchemaReloadToken((t) => t + 1));
	}, [settings.schemaValidationEnabled, watchVaultFile, schemaPath]);

	const schemaDiagnostics = useMemo<NodeDiagnostic[]>(() => {
		if (!schemaValidator || !document || document.treeSupported === false) return [];
		const out = validateAgainstSchema(schemaValidator, document.value, format);
		if (schemaPath) {
			for (const d of out) {
				if (!d.message.includes(schemaPath)) d.message = `${d.message} (schema: ${schemaPath})`;
			}
		}
		return out;
	}, [schemaValidator, document, format, schemaPath]);

	const allDiagnostics = useMemo<NodeDiagnostic[]>(
		() => [...(parseResult?.diagnostics ?? []), ...operationDiagnostics, ...mappingDiagnostics, ...schemaDiagnostics],
		[parseResult, operationDiagnostics, mappingDiagnostics, schemaDiagnostics],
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
	const statusHasError =
		!parseOk ||
		lastError !== null ||
		saveError !== null ||
		schemaError !== null ||
		allDiagnostics.some((diagnostic) => diagnostic.severity === "error");
	const largeFileBytes = byteLengthUtf8(source);
	const largeFile = largeFileBytes > settings.largeFileWarningBytes;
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

	const showTree = (mode === "tree" || mode === "split") && canTree;
	const showSource = mode === "source" || mode === "split" || !canTree;

	return (
		<div className="data-editor-container">
			{recoveryNotice && (
				<div className="data-editor-recovery-banner" role="alert">
					<span>
						Recovered unsaved draft ({new Date(recoveryNotice.savedAt).toLocaleString()}): {recoveryNotice.reason}
					</span>
					<button
						type="button"
						onClick={() => {
							setUndoStack((prev) => pushBoundedUndo(prev, source));
							lastHistoryEditRef.current = { kind: "structured", at: Date.now() };
							revisionRef.current += 1;
							// Restoring is a new edit: abandon the old redo branch.
							setRedoStack([]);
							setSource(recoveryNotice.source);
							scheduleIfSavable(recoveryNotice.source);
							setRecoveryNotice(null);
						}}
					>
						Restore draft
					</button>
					<button
						type="button"
						onClick={() => {
							// Discard exactly the reviewed version. If the
							// stored record changed meanwhile, it is left
							// intact and the banner refreshes to it.
							discardRecoveryRecord(filePath, {
								sessionId: recoveryNotice.sessionId,
								rev: recoveryNotice.rev,
								source: recoveryNotice.source,
							});
							advanceRecoveryNotice();
						}}
					>
						Discard
					</button>
				</div>
			)}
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
				searchPartial={search.partial}
				documentCount={documentCount}
				activeDocIndex={activeDocIndex}
					onActiveDocChange={(i) => {
					setActiveDocIndex(i);
					setSearchIndex(0);
					setExpandedIds(new Set([ROOT_ID]));
					setSelectedId(null);
					initializedExpanded.current = false;
				}}
				onModeChange={handleModeChange}
				onSearchChange={(q) => {
					setNavOrigin("search");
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
				canFormat={parseOk && document !== null && document.treeSupported !== false}
			/>
			<div className={`data-editor-body data-editor-body-${mode}`}>
				{/* Keep both panes mounted (hidden via CSS) so CodeMirror history
				    survives mode switches instead of being destroyed on unmount. */}
				<div className="data-editor-tree-wrapper" hidden={!(showTree && !isEmptyDocument)}>
					{canTree && !isEmptyDocument && (
						<TreePane
							rows={rows}
							selectedId={selectedId}
							expandedIds={expandedIds}
							keyMatchIds={search.keyIds}
							valueMatchIds={search.valueIds}
							currentMatchId={currentMatchId}
							anchorId={revealAnchor}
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
							onKeyDown={handleTreeKeyDown}
						/>
					)}
				</div>
				{showTree && canTree && isEmptyDocument && pendingRootType === null && (
					<div className="data-editor-tree-wrapper">
						<EmptyDocumentPlaceholder formatLabel={formatLabel} onCreate={handleCreateRoot} />
					</div>
				)}
				{showTree && canTree && isEmptyDocument && pendingRootType !== null && (
					<div className="data-editor-tree-wrapper">
						<PendingRootEditor
							rootType={pendingRootType}
							onMaterialize={handleMaterializeRoot}
							onCancel={handleCancelPendingRoot}
						/>
					</div>
				)}
				<div className="data-editor-source-wrapper" hidden={!showSource}>
					<CodeMirrorSource
						value={source}
						format={format}
						indentString={editorIndent}
						lineWrapping={settings.sourceWrap}
						diagnostics={parserDiagnostics}
						onChange={handleSourceChange}
						onUndo={handleUndo}
						onRedo={handleRedo}
						revealRequest={sourceRevealRequest}
					/>
				</div>
			</div>
				<DiagnosticsPanel
				diagnostics={allDiagnostics}
				onSelect={(d) => {
					if (d.location) {
						nextRevealRequestId.current += 1;
						setSourceRevealRequest({ id: nextRevealRequestId.current, location: d.location });
						setMode("source");
						return;
					}
					if (!d.path) return;
					if (mode === "source" && canTree) setMode("tree");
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
			<div className={`data-editor-status-bar${statusHasError ? " data-editor-status-bar-error" : ""}`}>
				<span role="status" aria-live="polite">
					{lastError ?? saveError ?? schemaError ?? statusMessage}
					{allDiagnostics.length > 0 && ` · ${allDiagnostics.length} diagnostic${allDiagnostics.length === 1 ? "" : "s"}`}
					{largeFile && ` · large file (${Math.round(largeFileBytes / 1024)}KB)`}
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
	if (pointer === "") return dot;
	return pointer;
}
