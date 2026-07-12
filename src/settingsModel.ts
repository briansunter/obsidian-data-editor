export type ViewMode = "tree" | "source" | "split";
export type JsonIndent = 2 | 4 | "tab";

export interface DataEditorSettings {
	defaultMode: ViewMode;
	autoSave: boolean;
	autoSaveDelay: number;
	defaultExpandDepth: number;

	jsonIndent: JsonIndent;
	jsonSortKeysOnFormat: boolean;
	jsonTrailingNewline: boolean;

	yamlShowAnchors: boolean;
	yamlConfirmLossy: boolean;

	sourceWrap: boolean;

	schemaValidationEnabled: boolean;
	schemaMappingsRaw: string;

	largeFileWarningBytes: number;
	allowSavingInvalidSource: boolean;
}

export const MAX_DEFAULT_EXPAND_DEPTH = 20;
const MAX_SAFE_FILE_SIZE_BYTES = Number.MAX_SAFE_INTEGER;

export const DEFAULT_SETTINGS: DataEditorSettings = {
	defaultMode: "tree",
	autoSave: true,
	autoSaveDelay: 500,
	defaultExpandDepth: 2,

	jsonIndent: 2,
	jsonSortKeysOnFormat: false,
	jsonTrailingNewline: true,

	yamlShowAnchors: true,
	yamlConfirmLossy: true,

	sourceWrap: false,

	schemaValidationEnabled: false,
	schemaMappingsRaw: "# pattern => schema-path\n# example: configs/*.json => schemas/config.schema.json\n",

	largeFileWarningBytes: 1024 * 1024,
	allowSavingInvalidSource: false,
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function booleanOrDefault(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
}

function stringOrDefault(value: unknown, fallback: string): string {
	return typeof value === "string" ? value : fallback;
}

function wholeNumberOrDefault(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), max);
}

/**
 * Converts persisted plugin data into the complete runtime settings contract.
 * Unknown keys are intentionally ignored so old and future persisted data is safe.
 */
export function normalizeSettings(value: unknown): DataEditorSettings {
	const persisted = isRecord(value) ? value : {};
	const defaultMode = persisted.defaultMode;
	const jsonIndent = persisted.jsonIndent;

	return {
		defaultMode:
			defaultMode === "tree" || defaultMode === "source" || defaultMode === "split"
				? defaultMode
				: DEFAULT_SETTINGS.defaultMode,
		autoSave: booleanOrDefault(persisted.autoSave, DEFAULT_SETTINGS.autoSave),
		autoSaveDelay: clamp(
			wholeNumberOrDefault(persisted.autoSaveDelay, DEFAULT_SETTINGS.autoSaveDelay),
			100,
			3_000,
		),
		defaultExpandDepth: clamp(
			wholeNumberOrDefault(persisted.defaultExpandDepth, DEFAULT_SETTINGS.defaultExpandDepth),
			0,
			MAX_DEFAULT_EXPAND_DEPTH,
		),

		jsonIndent: jsonIndent === 2 || jsonIndent === 4 || jsonIndent === "tab" ? jsonIndent : DEFAULT_SETTINGS.jsonIndent,
		jsonSortKeysOnFormat: booleanOrDefault(persisted.jsonSortKeysOnFormat, DEFAULT_SETTINGS.jsonSortKeysOnFormat),
		jsonTrailingNewline: booleanOrDefault(persisted.jsonTrailingNewline, DEFAULT_SETTINGS.jsonTrailingNewline),

		yamlShowAnchors: booleanOrDefault(persisted.yamlShowAnchors, DEFAULT_SETTINGS.yamlShowAnchors),
		yamlConfirmLossy: booleanOrDefault(persisted.yamlConfirmLossy, DEFAULT_SETTINGS.yamlConfirmLossy),

		sourceWrap: booleanOrDefault(persisted.sourceWrap, DEFAULT_SETTINGS.sourceWrap),

		schemaValidationEnabled: booleanOrDefault(
			persisted.schemaValidationEnabled,
			DEFAULT_SETTINGS.schemaValidationEnabled,
		),
		schemaMappingsRaw: stringOrDefault(persisted.schemaMappingsRaw, DEFAULT_SETTINGS.schemaMappingsRaw),

		largeFileWarningBytes: clamp(
			wholeNumberOrDefault(persisted.largeFileWarningBytes, DEFAULT_SETTINGS.largeFileWarningBytes),
			1,
			MAX_SAFE_FILE_SIZE_BYTES,
		),
		allowSavingInvalidSource: booleanOrDefault(
			persisted.allowSavingInvalidSource,
			DEFAULT_SETTINGS.allowSavingInvalidSource,
		),
	};
}
