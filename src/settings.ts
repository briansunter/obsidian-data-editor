import { App, PluginSettingTab, Setting } from "obsidian";
import type DataEditorPlugin from "./main";
import { MAX_DEFAULT_EXPAND_DEPTH, type ViewMode } from "./settingsModel";

export { DEFAULT_SETTINGS, type DataEditorSettings, type JsonIndent, type ViewMode } from "./settingsModel";

export class DataEditorSettingTab extends PluginSettingTab {
	plugin: DataEditorPlugin;

	constructor(app: App, plugin: DataEditorPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName("Default mode")
			.setDesc("Mode to use when opening a JSON or YAML file")
			.addDropdown((dropdown) =>
				dropdown
					.addOptions({ tree: "Tree", source: "Source", split: "Split" })
					.setValue(this.plugin.settings.defaultMode)
					.onChange(async (value) => {
						this.plugin.settings.defaultMode = value as ViewMode;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Auto-save")
			.setDesc("Automatically save changes")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.autoSave).onChange(async (value) => {
					this.plugin.settings.autoSave = value;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("Default expansion depth")
			.setDesc("Number of tree levels to expand when opening a document")
			.addSlider((slider) =>
				slider
					.setLimits(0, MAX_DEFAULT_EXPAND_DEPTH, 1)
					.setValue(this.plugin.settings.defaultExpandDepth)
					.setDynamicTooltip()
					.onChange(async (value) => {
						this.plugin.settings.defaultExpandDepth = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Auto-save delay")
			.setDesc("Delay in milliseconds before auto-saving (100-3000ms)")
			.addSlider((slider) =>
				slider
					.setLimits(100, 3000, 100)
					.setValue(this.plugin.settings.autoSaveDelay)
					.setDynamicTooltip()
					.onChange(async (value) => {
						this.plugin.settings.autoSaveDelay = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl).setName("JSON").setHeading();

		new Setting(containerEl)
			.setName("Indentation")
			.setDesc("Indent JSON with spaces or tab")
			.addDropdown((dropdown) =>
				dropdown
					.addOptions({ "2": "2 spaces", "4": "4 spaces", tab: "Tab" })
					.setValue(String(this.plugin.settings.jsonIndent))
					.onChange(async (value) => {
						this.plugin.settings.jsonIndent = value === "tab" ? "tab" : (Number(value) as 2 | 4);
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Sort keys when formatting")
			.setDesc("Sort object keys alphabetically when formatting. Tree edits and source saves preserve key order")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.jsonSortKeysOnFormat).onChange(async (value) => {
					this.plugin.settings.jsonSortKeysOnFormat = value;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("Trailing newline")
			.setDesc("Append a newline at the end of saved JSON files")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.jsonTrailingNewline).onChange(async (value) => {
					this.plugin.settings.jsonTrailingNewline = value;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl).setName("Source editor").setHeading();

		new Setting(containerEl)
			.setName("Wrap long lines")
			.setDesc("Soft-wrap lines that overflow the editor width")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.sourceWrap).onChange(async (value) => {
					this.plugin.settings.sourceWrap = value;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl).setName("YAML").setHeading();

		new Setting(containerEl)
			.setName("Show anchors and aliases")
			.setDesc("Display anchor / alias badges next to YAML rows")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.yamlShowAnchors).onChange(async (value) => {
					this.plugin.settings.yamlShowAnchors = value;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("Confirm lossy operations")
			.setDesc("Show a confirmation before applying YAML edits that may drop comments or styling")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.yamlConfirmLossy).onChange(async (value) => {
					this.plugin.settings.yamlConfirmLossy = value;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl).setName("Schema validation").setHeading();

		new Setting(containerEl)
			.setName("Enable schema validation")
			.setDesc("Validate files against JSON schema definitions in the vault")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.schemaValidationEnabled).onChange(async (value) => {
					this.plugin.settings.schemaValidationEnabled = value;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("Schema mappings")
			.setDesc(
				"One mapping per line in the form 'pattern => path/to/schema.json'. Patterns use * (any chars except /) and ** (any chars). Schema paths are vault-relative.",
			)
			.addTextArea((text) => {
				text
					.setValue(this.plugin.settings.schemaMappingsRaw)
					.onChange(async (value) => {
						this.plugin.settings.schemaMappingsRaw = value;
						await this.plugin.saveSettings();
					});
				text.inputEl.rows = 6;
				text.inputEl.classList.add("data-editor-mapping-textarea");
			});

		new Setting(containerEl).setName("Advanced").setHeading();

		new Setting(containerEl)
			.setName("Large file warning threshold")
			.setDesc("Show a large-file warning above this source size in bytes")
			.addText((text) =>
				text
					.setValue(String(this.plugin.settings.largeFileWarningBytes))
					.onChange(async (value) => {
						const bytes = Number(value);
						if (!Number.isSafeInteger(bytes) || bytes <= 0) return;
						this.plugin.settings.largeFileWarningBytes = bytes;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Allow saving invalid source")
			.setDesc("Permit saving when the file has parse errors. Off by default to prevent corruption")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.allowSavingInvalidSource).onChange(async (value) => {
					this.plugin.settings.allowSavingInvalidSource = value;
					await this.plugin.saveSettings();
				}),
			);
	}
}
