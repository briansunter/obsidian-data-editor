import { Plugin } from "obsidian";
import { DataEditorView, VIEW_TYPE_DATA_EDITOR } from "./view/DataEditorView";
import { DataEditorSettingTab, DEFAULT_SETTINGS, type DataEditorSettings } from "./settings";

export default class DataEditorPlugin extends Plugin {
	settings!: DataEditorSettings;

	async onload() {
		await this.loadSettings();

		this.registerView(VIEW_TYPE_DATA_EDITOR, (leaf) => new DataEditorView(leaf, this));
		this.registerExtensions(["json", "yaml", "yml"], VIEW_TYPE_DATA_EDITOR);

		this.addSettingTab(new DataEditorSettingTab(this.app, this));
	}

	onunload() {}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, (await this.loadData()) as Partial<DataEditorSettings>);
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}
