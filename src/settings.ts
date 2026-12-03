import { displaySettingsRows, type SettingsRow } from "./settingsRows";
import { App, PluginSettingTab } from "obsidian";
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
		displaySettingsRows(this.containerEl, this.getSettingDefinitions());
	}

	getSettingDefinitions(): SettingsRow[] {
		const rows: SettingsRow[] = [];

		rows.push({
			name: "Default mode",
			desc: "Mode to use when opening a JSON or YAML file",
			render: (setting) => {
				setting.addDropdown((dropdown) =>
						dropdown
							.addOptions({ tree: "Tree", source: "Source", split: "Split" })
							.setValue(this.plugin.settings.defaultMode)
							.onChange(async (value) => {
								this.plugin.settings.defaultMode = value as ViewMode;
								await this.plugin.saveSettings();
							}),
					);
			},
		});

		rows.push({
			name: "Auto-save",
			desc: "Automatically save changes",
			render: (setting) => {
				setting.addToggle((toggle) =>
						toggle.setValue(this.plugin.settings.autoSave).onChange(async (value) => {
							this.plugin.settings.autoSave = value;
							await this.plugin.saveSettings();
						}),
					);
			},
		});

		rows.push({
			name: "Default expansion depth",
			desc: "Number of tree levels to expand when opening a document",
			render: (setting) => {
				setting.addSlider((slider) =>
						slider
							.setLimits(0, MAX_DEFAULT_EXPAND_DEPTH, 1)
							.setValue(this.plugin.settings.defaultExpandDepth)
							.onChange(async (value) => {
								this.plugin.settings.defaultExpandDepth = value;
								await this.plugin.saveSettings();
							}),
					);
			},
		});

		rows.push({
			name: "Auto-save delay",
			desc: "Delay in milliseconds before auto-saving (100-3000ms)",
			render: (setting) => {
				setting.addSlider((slider) =>
						slider
							.setLimits(100, 3000, 100)
							.setValue(this.plugin.settings.autoSaveDelay)
							.onChange(async (value) => {
								this.plugin.settings.autoSaveDelay = value;
								await this.plugin.saveSettings();
							}),
					);
			},
		});

		rows.push({
			name: "JSON",
			searchable: false,
			render: (setting) => {
				setting.setHeading();
			},
		});

		rows.push({
			name: "Indentation",
			desc: "Indent JSON with spaces or tab",
			render: (setting) => {
				setting.addDropdown((dropdown) =>
						dropdown
							.addOptions({ "2": "2 spaces", "4": "4 spaces", tab: "Tab" })
							.setValue(String(this.plugin.settings.jsonIndent))
							.onChange(async (value) => {
								this.plugin.settings.jsonIndent = value === "tab" ? "tab" : (Number(value) as 2 | 4);
								await this.plugin.saveSettings();
							}),
					);
			},
		});

		rows.push({
			name: "Sort keys when formatting",
			desc: "Sort object keys alphabetically when formatting. Tree edits and source saves preserve key order",
			render: (setting) => {
				setting.addToggle((toggle) =>
						toggle.setValue(this.plugin.settings.jsonSortKeysOnFormat).onChange(async (value) => {
							this.plugin.settings.jsonSortKeysOnFormat = value;
							await this.plugin.saveSettings();
						}),
					);
			},
		});

		rows.push({
			name: "Trailing newline",
			desc: "Append a newline at the end of saved JSON files",
			render: (setting) => {
				setting.addToggle((toggle) =>
						toggle.setValue(this.plugin.settings.jsonTrailingNewline).onChange(async (value) => {
							this.plugin.settings.jsonTrailingNewline = value;
							await this.plugin.saveSettings();
						}),
					);
			},
		});

		rows.push({
			name: "Source editor",
			searchable: false,
			render: (setting) => {
				setting.setHeading();
			},
		});

		rows.push({
			name: "Wrap long lines",
			desc: "Soft-wrap lines that overflow the editor width",
			render: (setting) => {
				setting.addToggle((toggle) =>
						toggle.setValue(this.plugin.settings.sourceWrap).onChange(async (value) => {
							this.plugin.settings.sourceWrap = value;
							await this.plugin.saveSettings();
						}),
					);
			},
		});

		rows.push({
			name: "YAML",
			searchable: false,
			render: (setting) => {
				setting.setHeading();
			},
		});

		rows.push({
			name: "Show anchors and aliases",
			desc: "Display anchor / alias badges next to YAML rows",
			render: (setting) => {
				setting.addToggle((toggle) =>
						toggle.setValue(this.plugin.settings.yamlShowAnchors).onChange(async (value) => {
							this.plugin.settings.yamlShowAnchors = value;
							await this.plugin.saveSettings();
						}),
					);
			},
		});

		rows.push({
			name: "Confirm lossy operations",
			desc: "Show a confirmation before applying YAML edits that may drop comments or styling",
			render: (setting) => {
				setting.addToggle((toggle) =>
						toggle.setValue(this.plugin.settings.yamlConfirmLossy).onChange(async (value) => {
							this.plugin.settings.yamlConfirmLossy = value;
							await this.plugin.saveSettings();
						}),
					);
			},
		});

		rows.push({
			name: "Schema validation",
			searchable: false,
			render: (setting) => {
				setting.setHeading();
			},
		});

		rows.push({
			name: "Enable schema validation",
			desc: "Validate files against JSON schema definitions in the vault",
			render: (setting) => {
				setting.addToggle((toggle) =>
						toggle.setValue(this.plugin.settings.schemaValidationEnabled).onChange(async (value) => {
							this.plugin.settings.schemaValidationEnabled = value;
							await this.plugin.saveSettings();
						}),
					);
			},
		});

		rows.push({
			name: "Schema mappings",
			desc: "One mapping per line in the form 'pattern => path/to/schema.json'. Patterns use * (any chars except /) and ** (any chars). Schema paths are vault-relative.",
			render: (setting) => {
				setting.addTextArea((text) => {
						text
							.setValue(this.plugin.settings.schemaMappingsRaw)
							.onChange(async (value) => {
								this.plugin.settings.schemaMappingsRaw = value;
								await this.plugin.saveSettings();
							});
						text.inputEl.rows = 6;
						text.inputEl.classList.add("data-editor-mapping-textarea");
					});
			},
		});

		rows.push({
			name: "Advanced",
			searchable: false,
			render: (setting) => {
				setting.setHeading();
			},
		});

		rows.push({
			name: "Large file warning threshold",
			desc: "Show a large-file warning above this source size in bytes",
			render: (setting) => {
				setting.addText((text) =>
						text
							.setValue(String(this.plugin.settings.largeFileWarningBytes))
							.onChange(async (value) => {
								const bytes = Number(value);
								if (!Number.isSafeInteger(bytes) || bytes <= 0) return;
								this.plugin.settings.largeFileWarningBytes = bytes;
								await this.plugin.saveSettings();
							}),
					);
			},
		});

		rows.push({
			name: "Allow saving invalid source",
			desc: "Permit saving when the file has parse errors. Off by default to prevent corruption",
			render: (setting) => {
				setting.addToggle((toggle) =>
						toggle.setValue(this.plugin.settings.allowSavingInvalidSource).onChange(async (value) => {
							this.plugin.settings.allowSavingInvalidSource = value;
							await this.plugin.saveSettings();
						}),
					);
			},
		});
		return rows;
	}
}
