import { globToRegex } from "./glob";

export interface SchemaMapping {
	pattern: string;
	schemaPath: string;
}

interface CompiledMapping extends SchemaMapping {
	regex: RegExp;
}

export function parseSchemaMappings(raw: string): SchemaMapping[] {
	const mappings: SchemaMapping[] = [];
	if (!raw) return mappings;
	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (trimmed === "" || trimmed.startsWith("#")) continue;
		const match = /^(.+?)\s*=>\s*(.+)$/.exec(trimmed);
		if (!match) continue;
		const pattern = match[1]?.trim();
		const schemaPath = match[2]?.trim();
		if (!pattern || !schemaPath) continue;
		mappings.push({ pattern, schemaPath });
	}
	return mappings;
}

export interface SchemaRegistry {
	findSchemaPath(filePath: string): string | null;
}

export function buildSchemaRegistry(mappings: SchemaMapping[]): SchemaRegistry {
	const compiled: CompiledMapping[] = mappings.map((m) => ({ ...m, regex: globToRegex(m.pattern) }));
	return {
		findSchemaPath(filePath: string) {
			for (const m of compiled) {
				if (m.regex.test(filePath)) return m.schemaPath;
			}
			return null;
		},
	};
}
