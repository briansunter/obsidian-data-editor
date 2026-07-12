import { FileView, Notice, TFile, WorkspaceLeaf } from "obsidian";
import { createRoot, type Root } from "react-dom/client";
import DataEditorApp from "../app/DataEditorApp";
import type DataEditorPlugin from "../main";
import type { DataEditorSettings } from "../settings";
import { VIEW_TYPE_DATA_EDITOR, detectFormat, type DataFormat } from "./viewTypes";
import { resolveFileSave } from "./fileConflict";

export { VIEW_TYPE_DATA_EDITOR } from "./viewTypes";

interface LoadedDataFile {
	file: TFile;
	source: string;
	baseline: string;
	format: DataFormat;
}

export class DataEditorView extends FileView {
	private root: Root | null = null;
	private plugin: DataEditorPlugin;
	private loadedDataFile: LoadedDataFile | null = null;
	private loadGeneration = 0;
	private prepareUnload: (() => Promise<void>) | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: DataEditorPlugin) {
		super(leaf);
		this.plugin = plugin;
		this.register(this.plugin.subscribeToSettings((settings) => this.renderCurrentFile(settings)));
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
		await this.prepareCurrentSessionForUnload();
		if (generation !== this.loadGeneration) return;
		let content: string;
		try {
			content = await this.app.vault.read(file);
		} catch (error) {
			if (generation !== this.loadGeneration) return;
			throw error;
		}
		if (generation !== this.loadGeneration) return;

		this.loadedDataFile = {
			file,
			source: content,
			baseline: content,
			format: detectFormat(file.extension),
		};

		const container = this.contentEl;
		this.unmountRoot();
		container.empty();
		container.addClasses(["data-editor-view"]);

		this.root = createRoot(container);
		this.renderCurrentFile(this.plugin.getSettingsSnapshot());
	}

	async onUnloadFile(_file: TFile): Promise<void> {
		this.loadGeneration += 1;
		await this.prepareCurrentSessionForUnload();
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
				onSave={(text) => this.saveToDisk(session, text)}
				onPrepareUnload={this.setPrepareUnload}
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
		await this.app.vault.process(session.file, (currentDiskSource) => {
			const resolution = resolveFileSave(session.baseline, currentDiskSource, content);
			return resolution === "write" ? content : currentDiskSource;
		});
		session.baseline = content;
	}

	private setPrepareUnload = (prepare: (() => Promise<void>) | null): void => {
		this.prepareUnload = prepare;
	};

	private async prepareCurrentSessionForUnload(): Promise<void> {
		const prepare = this.prepareUnload;
		if (!prepare) return;
		try {
			await prepare();
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			new Notice(`Data Editor could not save before closing: ${detail}`);
		}
	}

	private loadVaultFile = async (path: string): Promise<string> => {
		return await this.app.vault.adapter.read(path);
	};
}
