import { useEffect, useMemo, useState } from "react";
import type { DataEditorSettings } from "../settings";
import type { ParsedDocument } from "../adapters/DataDocumentAdapter";
import { createDiagnostic, type NodeDiagnostic } from "../model/diagnostics";
import {
	buildSchemaRegistry,
	parseSchemaMappingsWithDiagnostics,
} from "../schema/schemaRegistry";
import { compileSchema, validateAgainstSchema } from "../schema/schemaValidator";
import type { ValidateFunction } from "../schema/draft7";

interface SchemaOptions {
	settings: DataEditorSettings;
	filePath: string;
	document: ParsedDocument | null;
	loadVaultFile?: (path: string) => Promise<string>;
	watchVaultFile?: (path: string, listener: () => void) => () => void;
}

export function useSchemaDiagnostics({ settings, filePath, document, loadVaultFile, watchVaultFile }: SchemaOptions) {
	const [schemaValidator, setSchemaValidator] = useState<ValidateFunction | null>(null);
	const [schemaError, setSchemaError] = useState<string | null>(null);
	const [schemaPath, setSchemaPath] = useState<string | null>(null);
	const [mappingDiagnostics, setMappingDiagnostics] = useState<NodeDiagnostic[]>([]);
	// Bumped on window focus so an externally edited schema file is reloaded
	// instead of validating indefinitely against a stale cached validator.
	const [schemaReloadToken, setSchemaReloadToken] = useState(0);

	useEffect(() => {
		if (!settings.schemaValidationEnabled || typeof window === "undefined" || typeof window.addEventListener !== "function") {
			return;
		}
		const onFocus = () => setSchemaReloadToken((t) => t + 1);
		window.addEventListener("focus", onFocus);
		return () => window.removeEventListener("focus", onFocus);
	}, [settings.schemaValidationEnabled]);

	useEffect(() => {
		if (!settings.schemaValidationEnabled || !loadVaultFile) {
			setSchemaValidator(null);
			setSchemaError(null);
			setSchemaPath(null);
			setMappingDiagnostics([]);
			return;
		}
		const parsed = parseSchemaMappingsWithDiagnostics(settings.schemaMappingsRaw);
		setMappingDiagnostics(
			parsed.diagnostics.map((message) =>
				createDiagnostic({ severity: "warning", source: "semantic", message }),
			),
		);
		const registry = buildSchemaRegistry(parsed.mappings);
		const path = registry.findSchemaPath(filePath);
		setSchemaPath(path);
		if (!path) {
			setSchemaValidator(null);
			setSchemaError(parsed.diagnostics.length > 0 ? parsed.diagnostics[0] ?? null : null);
			return;
		}
		// Do not validate against the previous Mapping while the replacement
		// schema is still loading.
		setSchemaValidator(null);
		setSchemaError(null);
		let cancelled = false;
		void (async () => {
			try {
				const text = await loadVaultFile(path);
				if (cancelled) return;
				const v = compileSchema(path, text);
				if (!v) {
					setSchemaValidator(null);
					setSchemaError(
						`Could not compile schema at ${path} (unsupported $async schema or invalid JSON)`,
					);
					return;
				}
				setSchemaValidator(() => v);
				setSchemaError(null);
			} catch (error) {
				if (cancelled) return;
				setSchemaValidator(null);
				setSchemaError(`Failed to load schema: ${error instanceof Error ? error.message : String(error)}`);
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [settings.schemaValidationEnabled, settings.schemaMappingsRaw, filePath, loadVaultFile, schemaReloadToken]);

	useEffect(() => {
		// Vault-event invalidation: a mapped schema edited in another pane
		// (same window, no focus change) must still refresh the validator.
		if (!settings.schemaValidationEnabled || !watchVaultFile || !schemaPath) return;
		return watchVaultFile(schemaPath, () => setSchemaReloadToken((t) => t + 1));
	}, [settings.schemaValidationEnabled, watchVaultFile, schemaPath]);

	const schemaDiagnostics = useMemo<NodeDiagnostic[]>(() => {
		if (!schemaValidator || !document || document.treeSupported === false) return [];
		const out = validateAgainstSchema(schemaValidator, document.value, document.format);
		if (schemaPath) {
			for (const d of out) {
				if (!d.message.includes(schemaPath)) d.message = `${d.message} (schema: ${schemaPath})`;
			}
		}
		return out;
	}, [schemaValidator, document, schemaPath]);

	return { schemaDiagnostics, schemaError, mappingDiagnostics };
}
