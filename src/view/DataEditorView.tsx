import { FileView, TFile, WorkspaceLeaf } from "obsidian";
import { createRoot, type Root } from "react-dom/client";
import DataEditorApp from "../app/DataEditorApp";
import type DataEditorPlugin from "../main";
import { VIEW_TYPE_DATA_EDITOR, detectFormat } from "./viewTypes";

export { VIEW_TYPE_DATA_EDITOR } from "./viewTypes";

export class DataEditorView extends FileView {
	private root: Root | null = null;
	private plugin: DataEditorPlugin;

	constructor(leaf: WorkspaceLeaf, plugin: DataEditorPlugin) {
		super(leaf);
		this.plugin = plugin;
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
		const content = await this.app.vault.read(file);
		const format = detectFormat(file.extension);

		const container = this.contentEl;
		this.unmountRoot();
		container.empty();
		container.addClasses(["data-editor-view"]);

		const loadVaultFile = async (path: string): Promise<string> => {
			return await this.app.vault.adapter.read(path);
		};

		this.root = createRoot(container);
		this.root.render(
			<DataEditorApp
				initialSource={content}
				format={format}
				filePath={file.path}
				settings={this.plugin.settings}
				loadVaultFile={loadVaultFile}
				onSave={(text) => this.saveToDisk(file, text)}
			/>,
		);
	}

	onUnloadFile(_file: TFile): Promise<void> {
		this.unmountRoot();
		return Promise.resolve();
	}

	private unmountRoot(): void {
		if (this.root) {
			this.root.unmount();
			this.root = null;
		}
	}

	private async saveToDisk(file: TFile, content: string): Promise<void> {
		await this.app.vault.modify(file, content);
	}
}
