import { describe, expect, test } from "bun:test";
import {
	DEFAULT_SETTINGS,
	MAX_DEFAULT_EXPAND_DEPTH,
	normalizeSettings,
} from "../src/settingsModel";
import type { DataEditorSettings } from "../src/settings";

describe("normalizeSettings", () => {
	test("preserves a complete valid persisted settings object", () => {
		const persisted: DataEditorSettings = {
			...DEFAULT_SETTINGS,
			defaultMode: "split",
			autoSaveDelay: 1_200,
			defaultExpandDepth: 8,
			jsonIndent: "tab",
			largeFileWarningBytes: 8_192,
		};

		expect(normalizeSettings(persisted)).toEqual(persisted);
	});

	test("uses defaults for missing, non-object, and invalid enum, boolean, and string values", () => {
		const normalized = normalizeSettings({
			defaultMode: "table",
			autoSave: "yes",
			jsonIndent: 3,
			jsonSortKeysOnFormat: 1,
			jsonTrailingNewline: null,
			yamlShowAnchors: [],
			yamlConfirmLossy: "false",
			sourceWrap: 0,
			schemaValidationEnabled: "enabled",
			schemaMappingsRaw: ["*.json => schema.json"],
			allowSavingInvalidSource: undefined,
		});

		expect(normalized).toEqual(DEFAULT_SETTINGS);
		expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS);
		expect(normalizeSettings("not settings")).toEqual(DEFAULT_SETTINGS);
	});

	test("retains valid settings independently of unrelated invalid values", () => {
		const normalized = normalizeSettings({
			defaultMode: "source",
			autoSave: false,
			jsonIndent: 4,
			schemaMappingsRaw: "notes/**/*.yaml => schemas/note.json",
			allowSavingInvalidSource: true,
			autoSaveDelay: "500",
		});

		expect(normalized.defaultMode).toBe("source");
		expect(normalized.autoSave).toBe(false);
		expect(normalized.jsonIndent).toBe(4);
		expect(normalized.schemaMappingsRaw).toBe("notes/**/*.yaml => schemas/note.json");
		expect(normalized.allowSavingInvalidSource).toBe(true);
		expect(normalized.autoSaveDelay).toBe(DEFAULT_SETTINGS.autoSaveDelay);
	});

	test("clamps whole-number auto-save delays to the supported range", () => {
		expect(normalizeSettings({ autoSaveDelay: -1 }).autoSaveDelay).toBe(100);
		expect(normalizeSettings({ autoSaveDelay: 4_000 }).autoSaveDelay).toBe(3_000);
		expect(normalizeSettings({ autoSaveDelay: 750 }).autoSaveDelay).toBe(750);
	});

	test("rejects non-finite and fractional auto-save delays", () => {
		for (const value of [NaN, Infinity, -Infinity, 500.5]) {
			expect(normalizeSettings({ autoSaveDelay: value }).autoSaveDelay).toBe(DEFAULT_SETTINGS.autoSaveDelay);
		}
	});

	test("keeps expand depth within a nonnegative practical bound", () => {
		expect(normalizeSettings({ defaultExpandDepth: -3 }).defaultExpandDepth).toBe(0);
		expect(normalizeSettings({ defaultExpandDepth: MAX_DEFAULT_EXPAND_DEPTH + 1 }).defaultExpandDepth).toBe(
			MAX_DEFAULT_EXPAND_DEPTH,
		);
		expect(normalizeSettings({ defaultExpandDepth: 4 }).defaultExpandDepth).toBe(4);
		expect(normalizeSettings({ defaultExpandDepth: 1.5 }).defaultExpandDepth).toBe(
			DEFAULT_SETTINGS.defaultExpandDepth,
		);
	});

	test("accepts only positive whole-number large-file thresholds", () => {
		expect(normalizeSettings({ largeFileWarningBytes: 1 }).largeFileWarningBytes).toBe(1);
		expect(normalizeSettings({ largeFileWarningBytes: 0 }).largeFileWarningBytes).toBe(1);
		expect(normalizeSettings({ largeFileWarningBytes: -1 }).largeFileWarningBytes).toBe(1);
		for (const value of [Infinity, NaN, 12.5, "1024"]) {
			expect(normalizeSettings({ largeFileWarningBytes: value }).largeFileWarningBytes).toBe(
				DEFAULT_SETTINGS.largeFileWarningBytes,
			);
		}
	});
});
