import { globToRegex, type GlobMatcher } from "./glob";

export interface SchemaMapping {
	pattern: string;
	schemaPath: string;
}

interface CompiledMapping extends SchemaMapping {
	matcher: GlobMatcher;
}

/**
 * Keep schema resolution inside the vault. We remove harmless `.` and empty
 * segments (for example `./schemas//data.json`) but reject anything that could
 * name a different root or rely on platform-specific path handling.
 */
function normalizeSchemaPath(rawPath: string): string | null {
	if (!rawPath || rawPath.includes("\\") || rawPath.includes("\0")) return null;
	if (rawPath.startsWith("/")) return null;
	// This catches URL schemes (https:, file:, etc.) and Windows drive paths.
	if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(rawPath)) return null;

	const segments = rawPath.split("/");
	if (segments.some((segment) => segment === "..")) return null;

	const normalized = segments.filter((segment) => segment !== "" && segment !== ".").join("/");
	// Check again after removing a leading `./`, so it cannot disguise a
	// scheme or drive prefix (for example `./https://...`).
	if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(normalized)) return null;
	return normalized || null;
}

export interface SchemaMappingParseResult {
	mappings: SchemaMapping[];
	/** Human-readable diagnostics for lines that were skipped. */
	diagnostics: string[];
}

export function parseSchemaMappingsWithDiagnostics(raw: string): SchemaMappingParseResult {
	const mappings: SchemaMapping[] = [];
	const diagnostics: string[] = [];
	if (!raw) return { mappings, diagnostics };
	raw.split(/\r?\n/).forEach((line, index) => {
		const trimmed = line.trim();
		if (trimmed === "" || trimmed.startsWith("#")) return;
		const match = /^(.+?)\s*=>\s*(.+)$/.exec(trimmed);
		if (!match) {
			diagnostics.push(`Line ${index + 1}: expected "pattern => path/to/schema.json"`);
			return;
		}
		const pattern = match[1]?.trim();
		const rawPath = match[2]?.trim() ?? "";
		const schemaPath = normalizeSchemaPath(rawPath);
		if (!pattern || !schemaPath) {
			diagnostics.push(
				!pattern
					? `Line ${index + 1}: empty file pattern`
					: `Line ${index + 1}: rejected unsafe schema path "${rawPath}" (must be vault-relative, no "..", "/", "\\", or URL schemes)`,
			);
			return;
		}
		mappings.push({ pattern, schemaPath });
	});
	return { mappings, diagnostics };
}

export function parseSchemaMappings(raw: string): SchemaMapping[] {
	return parseSchemaMappingsWithDiagnostics(raw).mappings;
}

export interface SchemaRegistry {
	findSchemaPath(filePath: string): string | null;
}

export function buildSchemaRegistry(mappings: SchemaMapping[]): SchemaRegistry {
	const compiled: CompiledMapping[] = mappings.flatMap((mapping) => {
		const schemaPath = normalizeSchemaPath(mapping.schemaPath);
		if (!schemaPath) return [];
		return [{ ...mapping, schemaPath, matcher: globToRegex(mapping.pattern) }];
	});
	return {
		findSchemaPath(filePath: string) {
			for (const m of compiled) {
				if (m.matcher.test(filePath)) return m.schemaPath;
			}
			return null;
		},
	};
}
