import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DataEditorSettings, ViewMode } from "../settings";
import type { DataFormat } from "../view/viewTypes";
import { useTreeSearch } from "./useTreeSearch";
import { useAutoSave } from "./useAutoSave";
import { jsonAdapter } from "../adapters/jsonAdapter";
import { yamlAdapter } from "../adapters/yamlAdapter";
import type { DataDocumentAdapter, ParsedDocument, SerializeOptions } from "../adapters/DataDocumentAdapter";
import {
	pathAppend,
	pathParent,
	pathToCanonicalId,
	ROOT_ID,
} from "../model/path";
import type { TreeNode } from "../model/tree";
import type { DataOperation, StructuredValue, StructuredValueType } from "../model/operations";
import Toolbar from "../components/Toolbar";
import EditConfirmation from "../components/EditConfirmation";
import TreePane from "../components/TreePane";
import CodeMirrorSource from "../components/CodeMirrorSource";
import DiagnosticsPanel from "../components/DiagnosticsPanel";
import EmptyDocumentPlaceholder from "../components/EmptyDocumentPlaceholder";
import PendingRootEditor from "../components/PendingRootEditor";
import { useSchemaDiagnostics } from "./useSchemaDiagnostics";
import type { NodeDiagnostic } from "../model/diagnostics";
import {
	createSourceParser,
	prepareDocumentOperation,
	prepareDocumentSerialization,
	type PreparedDocumentOperation,
} from "./documentOperations";
import type {
	CloseResult,
	ExternalChangeFn,
	ExternalChangeOutcome,
	PrepareUnloadFn,
} from "./closeOutcome";
import {
	clearRecoveryForText,
	discardRecoveryRecord,
	findActionableRecovery,
} from "./recoveryStore";
import { nextSavedBaseline, prepareSessionUnload } from "./sessionClose";
import {
	allExpandedIds,
	defaultExpandedIds,
	resolveRevealAnchor,
	shouldGroupSourceEdit,
	uniqueObjectKey,
	renameExpandedBranch,
	type HistoryEditMeta,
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
	onExternalChange?: (handler: ExternalChangeFn | null) => void;
}

function pickAdapter(format: DataFormat): DataDocumentAdapter | null {
	if (format === "json") return jsonAdapter;
	if (format === "yaml") return yamlAdapter;
	return null;
}

export const EXTERNAL_CHANGE_CONFLICT_MESSAGE =
	"File changed outside Data Editor. Your unsaved edits are kept here and will not overwrite it. Copy them, then reopen the file.";

type PreparedEdit = Extract<PreparedDocumentOperation, { ok: true }>;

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
	onExternalChange,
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
	const treeRef = useRef<HTMLDivElement | null>(null);
	const [lossyEdit, setLossyEdit] = useState<{
		reason: string;
		prepared: PreparedEdit;
		operation: DataOperation;
		revision: number;
		docIndex: number;
	} | null>(null);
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

	// Read through a ref so a rename (a new filePath for the same open file)
	// does not reset the session and discard unsaved edits.
	const filePathRef = useRef(filePath);
	filePathRef.current = filePath;

	useEffect(() => {
		const filePath = filePathRef.current;
		setLossyEdit(null);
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
	}, [initialSource, cancel, showRecoveryNotice]);

	const parseSource = useMemo(() => adapter && createSourceParser(adapter), [adapter]);
	const parseResult = useMemo(() => {
		if (!adapter || !parseSource) return null;
		const result = parseSource(source);
		if (result.document && activeDocIndex !== 0) {
			return { ...result, document: adapter.selectDocument(result.document, activeDocIndex) };
		}
		return result;
	}, [adapter, parseSource, source, activeDocIndex]);
	const document: ParsedDocument | null = parseResult?.document ?? null;
	const parseOk = parseResult?.ok ?? false;
	const parseError = !parseResult?.ok ? parseResult?.diagnostics[0]?.message ?? null : null;
	const canTree = adapter !== null && parseOk && document?.treeSupported !== false;
	const visibleMode = canTree ? mode : "source";
	const showTree = visibleMode !== "source";
	const showSource = visibleMode !== "tree";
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

	// The file changed on disk outside this editor (sync, git, another app).
	// A clean editor shows the new contents; unsaved edits are never
	// replaced, and the conflict is reported now instead of at save time.
	const handleExternalChange = useCallback(
		(diskText: string, matchesBaseline: boolean): ExternalChangeOutcome => {
			if (matchesBaseline) {
				// Disk is back to what this pane last saved: any conflict
				// reported earlier is resolved; nothing else changes.
				setSaveError((prev) => (prev === EXTERNAL_CHANGE_CONFLICT_MESSAGE ? null : prev));
				return "adopted";
			}
			if (diskText === sourceRef.current) {
				cancel();
				savedSourceRef.current = diskText;
				setSavedSource(diskText);
				clearRecoveryForText(filePath, diskText);
				setSaveError(null);
				return "adopted";
			}
			if (sourceRef.current !== savedSourceRef.current) {
				setSaveError(EXTERNAL_CHANGE_CONFLICT_MESSAGE);
				return "kept-draft";
			}
			cancel();
			setLossyEdit(null);
			sourceRef.current = diskText;
			savedSourceRef.current = diskText;
			setSource(diskText);
			setSavedSource(diskText);
			revisionRef.current += 1;
			// Undo would resurrect content that is no longer on disk.
			setUndoStack([]);
			setRedoStack([]);
			lastHistoryEditRef.current = null;
			setLastError(null);
			setSaveError(null);
			setOperationDiagnostics([]);
			return "adopted";
		},
		[cancel, filePath],
	);

	useEffect(() => {
		onExternalChange?.(handleExternalChange);
		return () => onExternalChange?.(null);
	}, [onExternalChange, handleExternalChange]);

	useEffect(() => {
		if (!canSave) cancel();
	}, [canSave, cancel]);

	useEffect(() => {
		if (initializedExpanded.current) return;
		if (!document || !showTree) return;
		initializedExpanded.current = true;
		setExpandedIds(defaultExpandedIds(document.value, format, settings.defaultExpandDepth));
	}, [document, showTree, format, settings.defaultExpandDepth]);

	const search = useTreeSearch(adapter, showTree ? document : null, searchQuery);

	const revealSearchResults = useCallback(() => {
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
	useEffect(revealSearchResults, [revealSearchResults]);

	useEffect(() => {
		if (!showTree) return;
		if (search.orderedIds.length === 0) {
			if (searchIndex !== 0) setSearchIndex(0);
			return;
		}
		if (searchIndex >= search.orderedIds.length) setSearchIndex(0);
	}, [search.orderedIds, searchIndex, showTree]);

	const rows = useMemo<TreeNode[]>(
		() => (showTree && adapter && document ? adapter.buildTree(document, expandedIds) : []),
		[adapter, document, expandedIds, showTree],
	);

	useEffect(() => {
		if (showTree && selectedId !== null && !rows.some((row) => row.id === selectedId)) {
			setSelectedId(null);
		}
	}, [rows, selectedId, showTree]);

	const currentMatchId = search.orderedIds[searchIndex] ?? null;

	const getValueAt = useCallback(
		(node: TreeNode): unknown => (adapter && document ? adapter.getValue(document, node.path) : undefined),
		[adapter, document],
	);

	const commitPrepared = useCallback(
		(prepared: PreparedEdit) => {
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
		[source, scheduleSave],
	);

	const dispatch = useCallback(
		(op: DataOperation): boolean => {
			if (!adapter || !document) {
				setLastError("Cannot edit: parse error");
				return false;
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
				return false;
			}
			if (prepared.lossiness?.level === "error") {
				setOperationDiagnostics(prepared.diagnostics);
				setLastError(prepared.lossiness.reason);
				return false;
			}
			if (prepared.lossiness && (format === "json" || settings.yamlConfirmLossy)) {
				setLossyEdit({
					reason: prepared.lossiness.reason, prepared, operation: op,
					revision: revisionRef.current, docIndex: activeDocIndex,
				});
				return false;
			}
			commitPrepared(prepared);
			return true;
		},
		[adapter, document, format, serializeOptions, settings.yamlConfirmLossy, activeDocIndex, commitPrepared],
	);

	const scheduleIfSavable = useCallback(
		(next: string) => {
			if (!parseSource) return;
			const result = parseSource(next);
			if (result.ok || settings.allowSavingInvalidSource) scheduleSave(next);
			else cancel();
		},
		[parseSource, cancel, scheduleSave, settings.allowSavingInvalidSource],
	);

	const handleSourceChange = useCallback(
		(next: string) => {
			setLossyEdit(null);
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

	const handleToggleExpand = useCallback((node: TreeNode) => {
		handleSelect(node);
		setExpandedIds((prev) => {
			const next = new Set(prev);
			if (next.has(node.id)) next.delete(node.id);
			else next.add(node.id);
			return next;
		});
	}, [handleSelect]);

	const handleCommitValue = useCallback(
		(node: TreeNode, value: unknown) => dispatch({ type: "set-value", path: node.path, value: value as StructuredValue }),
		[dispatch],
	);

	const handleCommitKey = useCallback(
		(node: TreeNode, nextKey: string) => {
			const parent = pathParent(node.path);
			if (!parent || !dispatch({ type: "rename-key", path: node.path, nextKey })) return;
			const id = pathToCanonicalId(pathAppend(parent, { type: "key", key: nextKey }));
			setExpandedIds((prev) => renameExpandedBranch(prev, node.id, id));
			setNavOrigin("select");
			setSelectedId(id);
		},
		[dispatch],
	);

	const handleAddChild = useCallback(
		(node: TreeNode) => {
			if (!adapter || !document) return;
			const value = adapter.getValue(document, node.path);
			if (value === null || typeof value !== "object") return;
			const child = Array.isArray(value)
				? { type: "index" as const, index: value.length }
				: { type: "key" as const, key: uniqueObjectKey(value as Record<string, unknown>, "key") };
			if (!dispatch({
				type: "insert-child", parentPath: node.path, position: "child-end",
				key: child.type === "key" ? child.key : undefined, value: null,
			})) return;
			setExpandedIds((prev) => new Set(prev).add(node.id));
			setNavOrigin("select");
			setSelectedId(pathToCanonicalId(pathAppend(node.path, child)));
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

	const handleConvertType = useCallback(
		(node: TreeNode, type: StructuredValueType) => {
			handleSelect(node);
			dispatch({ type: "convert-node", path: node.path, nextType: type });
		},
		[dispatch, handleSelect],
	);

	const navigateSearch = (direction: number) => {
		const count = search.orderedIds.length;
		if (!count) return;
		revealSearchResults();
		setNavOrigin("search");
		setSearchIndex((index) => (index + direction + count) % count);
	};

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
		commitPrepared(prepared);
	}, [adapter, document, serializeOptions, commitPrepared]);

	const documentCount = parseResult?.document?.documentCount ?? 1;
	useEffect(() => {
		if (activeDocIndex >= documentCount) setActiveDocIndex(0);
	}, [activeDocIndex, documentCount]);

	const { schemaDiagnostics, schemaError, mappingDiagnostics } = useSchemaDiagnostics({
		settings, filePath, document, loadVaultFile, watchVaultFile,
	});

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
	const largeFileBytes = useMemo(() => byteLengthUtf8(source), [source]);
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

	return (
		<div className="data-editor-container">
			{lossyEdit && lossyEdit.revision === revisionRef.current && lossyEdit.docIndex === activeDocIndex && (
				<EditConfirmation
					focusTarget={treeRef}
					operation={lossyEdit.operation}
					reason={lossyEdit.reason}
					preview={lossyEdit.prepared.preview}
					documentNumber={documentCount > 1 ? lossyEdit.docIndex + 1 : undefined}
					onCancel={() => setLossyEdit(null)}
					onConfirm={() => {
						setLossyEdit(null);
						// Only apply the exact candidate the user reviewed.
						if (lossyEdit.revision === revisionRef.current && lossyEdit.docIndex === activeDocIndex) {
							commitPrepared(lossyEdit.prepared);
						}
					}}
				/>
			)}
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
				mode={visibleMode}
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
					setLossyEdit(null);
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
				onSearchNext={() => navigateSearch(1)}
				onSearchPrev={() => navigateSearch(-1)}
				onExpandAll={handleExpandAll}
				onCollapseAll={handleCollapseAll}
				onUndo={handleUndo}
				onRedo={handleRedo}
				onSaveNow={handleSaveNow}
				onFormat={handleFormat}
				canFormat={parseOk && document !== null && document.treeSupported !== false}
			/>
			<div className={`data-editor-body data-editor-body-${visibleMode}`}>
				{/* Keep the source editor mounted to preserve its selection and scroll position. */}
				<div className="data-editor-tree-wrapper" hidden={!(showTree && !isEmptyDocument)}>
					{showTree && !isEmptyDocument && (
						<TreePane
							key={activeDocIndex}
							treeRef={treeRef}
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
							onConvertType={handleConvertType}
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
					setNavOrigin("select");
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
					<span>{source.length.toLocaleString()} chars</span>
				</span>
			</div>
		</div>
	);
}
