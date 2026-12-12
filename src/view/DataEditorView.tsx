import { FileView, Notice, TFile, WorkspaceLeaf } from "obsidian";
import { createRoot, type Root } from "react-dom/client";
import DataEditorApp from "../app/DataEditorApp";
import type DataEditorPlugin from "../main";
import type { DataEditorSettings } from "../settings";
import { VIEW_TYPE_DATA_EDITOR, detectFormat, type DataFormat } from "./viewTypes";
import { resolveFileSave } from "./fileConflict";
import type { CloseResult, ExternalChangeFn, PrepareUnloadFn } from "../app/closeOutcome";
import { setRecoveryVaultScope } from "../app/recoveryStore";

export { VIEW_TYPE_DATA_EDITOR } from "./viewTypes";

interface LoadedDataFile {
	file: TFile;
	source: string;
	baseline: string;
	format: DataFormat;
	/** Text of a save in progress, so its own modify event is not mistaken for an external change. */
	writing: string | null;
	/** Settles when the in-flight save (if any) has finished. */
	saving: Promise<void>;
	/** Bumped when a save starts or ends; a disk read spanning a save is stale. */
	saveEpoch: number;
	/** Latest external-change check; older checks yield to it. */
	syncSeq: number;
	/** A modify arrived before the editor registered its handler. */
	syncMissed: boolean;
}

export class DataEditorView extends FileView {
	private root: Root | null = null;
	private plugin: DataEditorPlugin;
	private loadedDataFile: LoadedDataFile | null = null;
	private loadGeneration = 0;
	private prepareUnload: PrepareUnloadFn | null = null;
	private externalChange: ExternalChangeFn | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: DataEditorPlugin) {
		super(leaf);
		this.plugin = plugin;
		// Isolate recovery records per vault when the host shares one
		// storage backend. Falls back to unscoped storage when the vault
		// name is unavailable (including test fakes).
		setRecoveryVaultScope(this.resolveVaultScope());
		this.register(this.plugin.subscribeToSettings((settings) => this.renderCurrentFile(settings)));
		// Renaming the open file keeps the session: re-render so the editor
		// uses the new path for recovery copies and schema lookup.
		this.registerEvent(
			this.app.vault.on("rename", (file) => {
				const session = this.loadedDataFile;
				if (session && file === session.file) this.renderCurrentFile(this.plugin.getSettingsSnapshot());
			}),
		);
		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				const session = this.loadedDataFile;
				if (session && file.path === session.file.path) void this.syncExternalChange(session);
			}),
		);
	}

	private resolveVaultScope(): string | null {
		const vault = this.app.vault as unknown as { getName?: () => unknown };
		const name = typeof vault.getName === "function" ? vault.getName() : null;
		return typeof name === "string" && name.length > 0 ? name : null;
	}

	getViewType(): string {
		return VIEW_TYPE_DATA_EDITOR;
	}

	getDisplayText(): string {
		return this.file?.name ?? "Data Editor";
	}

	getIcon(): string {
		return "file-json";
	}

	async onLoadFile(file: TFile): Promise<void> {
		const generation = ++this.loadGeneration;
		const closeResult = await this.prepareCurrentSessionForUnload();
		if (generation !== this.loadGeneration) return;
		if (closeResult?.kind === "blocked") {
			// The current draft is neither persisted nor durably recovered.
			// Abort this controlled replacement and retain the session so
			// the only copy is not destroyed.
			return;
		}
		let content: string;
		try {
			content = await this.app.vault.read(file);
		} catch (error) {
			if (generation !== this.loadGeneration) return;
			throw error;
		}
		if (generation !== this.loadGeneration) return;
		// The outgoing root stayed mounted during the incoming read, so the
		// draft may have changed after the first preservation above. Preserve
		// again immediately before replacement: the window between the two
		// preparations is synchronous teardown below, leaving no gap for
		// further edits to escape.
		const lateResult = await this.prepareCurrentSessionForUnload();
		if (generation !== this.loadGeneration) return;
		if (lateResult?.kind === "blocked") return;
		if (this.loadedDataFile && this.loadedDataFile.file.path === file.path) {
			// Same-file reload: late preservation may just have written a
			// newer draft to disk. Refresh the snapshot instead of mounting
			// the stale captured content over it.
			try {
				content = await this.app.vault.read(file);
			} catch (error) {
				if (generation !== this.loadGeneration) return;
				throw error;
			}
			if (generation !== this.loadGeneration) return;
		}

		this.loadedDataFile = {
			file,
			source: content,
			baseline: content,
			format: detectFormat(file.extension),
			writing: null,
			saving: Promise.resolve(),
			saveEpoch: 0,
			syncSeq: 0,
			syncMissed: false,
		};

		const container = this.contentEl;
		this.unmountRoot();
		container.empty();
		container.addClasses(["data-editor-view"]);

		this.root = createRoot(container);
		this.renderCurrentFile(this.plugin.getSettingsSnapshot());
	}

	async onUnloadFile(_file: TFile): Promise<void> {
		const generation = ++this.loadGeneration;
		const closeResult = await this.prepareCurrentSessionForUnload();
		// A new file may have started loading while the flush was in flight;
		// never destroy the incoming session's state.
		if (generation !== this.loadGeneration) return;
		if (closeResult?.kind === "blocked") {
			// No durable copy exists. Retain session ownership instead of
			// destroying the only draft; the host may still force teardown,
			// but the view must not do it preemptively.
			return;
		}
		this.loadedDataFile = null;
		this.unmountRoot();
	}

	private renderCurrentFile(settings: DataEditorSettings): void {
		if (!this.root || !this.loadedDataFile) return;
		const session = this.loadedDataFile;
		const { file, format, source } = session;
		this.root.render(
			<DataEditorApp
				initialSource={source}
				format={format}
				filePath={file.path}
				settings={settings}
				loadVaultFile={this.loadVaultFile}
				watchVaultFile={this.watchVaultFile}
				onSave={(text) => this.saveToDisk(session, text)}
				onPrepareUnload={this.setPrepareUnload}
				onExternalChange={this.setExternalChange}
			/>,
		);
	}

	private unmountRoot(): void {
		if (this.root) {
			this.root.unmount();
			this.root = null;
		}
	}

	private async saveToDisk(session: LoadedDataFile, content: string): Promise<void> {
		// Saves are serialized by the editor's SaveCoordinator, so one slot
		// for the in-flight text is enough.
		session.writing = content;
		session.saveEpoch += 1;
		const write = this.app.vault
			.process(session.file, (currentDiskSource) => {
				const resolution = resolveFileSave(session.baseline, currentDiskSource, content);
				return resolution === "write" ? content : currentDiskSource;
			})
			.then(() => {
				session.baseline = content;
			});
		const settled = write.catch(() => undefined);
		session.saving = settled;
		try {
			await write;
		} finally {
			session.writing = null;
			session.saveEpoch += 1;
		}
	}

	/**
	 * React to the open file changing on disk. Our own saves are ignored;
	 * anything else is offered to the editor, which reloads when clean and
	 * keeps (and flags) unsaved edits otherwise.
	 */
	private async syncExternalChange(session: LoadedDataFile): Promise<void> {
		const seq = ++session.syncSeq;
		const isCurrent = (): boolean => session === this.loadedDataFile && seq === session.syncSeq;
		// A read that overlaps one of our own saves cannot tell our write
		// from someone else's; wait for the save and read again. A genuine
		// external change after that will still be on disk.
		for (let attempt = 0; attempt < 5; attempt++) {
			await session.saving;
			if (!isCurrent()) return;
			if (session.writing !== null) continue;
			const epoch = session.saveEpoch;
			let diskText: string;
			try {
				diskText = await this.app.vault.read(session.file);
			} catch {
				return;
			}
			if (!isCurrent()) return;
			if (epoch !== session.saveEpoch || session.writing !== null) continue;
			const handler = this.externalChange;
			if (!handler) {
				session.syncMissed = true;
				return;
			}
			// Only the save baseline moves: `session.source` is the mount-time
			// initialSource, and changing it would reset the editor on the
			// next settings render.
			const matchesBaseline = diskText === session.baseline;
			if (handler(diskText, matchesBaseline) === "adopted") session.baseline = diskText;
			return;
		}
	}

	private setPrepareUnload = (prepare: PrepareUnloadFn | null): void => {
		this.prepareUnload = prepare;
	};

	private setExternalChange = (handler: ExternalChangeFn | null): void => {
		this.externalChange = handler;
		const session = this.loadedDataFile;
		if (handler && session?.syncMissed) {
			session.syncMissed = false;
			void this.syncExternalChange(session);
		}
	};

	private async prepareCurrentSessionForUnload(): Promise<CloseResult | null> {
		const prepare = this.prepareUnload;
		if (!prepare) return null;
		try {
			const result = await prepare();
			if (result.kind === "recovered") {
				new Notice(
					`Data Editor preserved your unsaved draft as a recovery copy: ${result.reason}`,
				);
			} else if (result.kind === "blocked") {
				// A blocked outcome establishes NO durable copy — never
				// claim the draft was preserved.
				new Notice(
					`Data Editor could not save or preserve your draft: ${result.reason}`,
				);
			}
			return result;
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			new Notice(`Data Editor could not save before closing: ${detail}`);
			return { kind: "blocked", reason: detail };
		}
	}

	private watchVaultFile = (path: string, listener: () => void): (() => void) => {
		const refs = [
			this.app.vault.on("modify", (file) => {
				if (file.path === path) listener();
			}),
			this.app.vault.on("delete", (file) => {
				if (file.path === path) listener();
			}),
			// A rename-away must invalidate too: the new path no longer
			// matches, so check the previous path as well.
			this.app.vault.on("rename", (file, oldPath) => {
				if (file.path === path || oldPath === path) listener();
			}),
			// A deleted-then-recreated schema must refresh validation.
			this.app.vault.on("create", (file) => {
				if (file.path === path) listener();
			}),
		];
		return () => {
			for (const ref of refs) this.app.vault.offref(ref);
		};
	};

	private loadVaultFile = async (path: string): Promise<string> => {
		return await this.app.vault.adapter.read(path);
	};
}
