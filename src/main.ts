import { Plugin } from "obsidian";
import { DataEditorView, VIEW_TYPE_DATA_EDITOR } from "./view/DataEditorView";
import { DataEditorSettingTab, type DataEditorSettings } from "./settings";
import { normalizeSettings } from "./settingsModel";
import { moveRecoveryCopies, setRecoveryVaultScope } from "./app/recoveryStore";

const DATA_FILE = /\.(?:json|ya?ml)$/i;

export type SettingsChangeListener = (settings: DataEditorSettings) => void;

export default class DataEditorPlugin extends Plugin {
	declare settings: DataEditorSettings;
	private readonly settingsListeners = new Set<SettingsChangeListener>();

	async onload() {
		await this.loadSettings();

		this.registerView(VIEW_TYPE_DATA_EDITOR, (leaf) => new DataEditorView(leaf, this));
		this.registerExtensions(["json", "yaml", "yml"], VIEW_TYPE_DATA_EDITOR);

		this.addSettingTab(new DataEditorSettingTab(this.app, this));

		const vaultName = this.app.vault.getName();
		setRecoveryVaultScope(vaultName.length > 0 ? vaultName : null);
		// Recovery copies are keyed by path: carry them along when a data
		// file is renamed or moved, whether or not it is open.
		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				if (!DATA_FILE.test(oldPath) && !DATA_FILE.test(file.path)) return;
				moveRecoveryCopies(oldPath, file.path);
			}),
		);
	}

	onunload() {}

	async loadSettings() {
		this.settings = normalizeSettings(await this.loadData());
	}

	async saveSettings() {
		this.settings = normalizeSettings(this.settings);
		await this.saveData(this.settings);
		this.notifySettingsChanged();
	}

	getSettingsSnapshot(): DataEditorSettings {
		return { ...this.settings };
	}

	subscribeToSettings(listener: SettingsChangeListener): () => void {
		this.settingsListeners.add(listener);
		return () => this.settingsListeners.delete(listener);
	}

	private notifySettingsChanged(): void {
		for (const listener of this.settingsListeners) {
			listener(this.getSettingsSnapshot());
		}
	}
}
