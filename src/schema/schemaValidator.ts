import { prepareSchema, type SchemaIssue as ErrorObject, type ValidateFunction } from "./draft7";
import { createDiagnostic, type NodeDiagnostic } from "../model/diagnostics";
import type { DataFormat } from "../view/viewTypes";
import type { DataPath, DataPathSegment } from "../model/path";

interface CacheEntry {
	schema: Record<string, unknown>;
	schemaText: string;
	schemaId: string | undefined;
	validator: ValidateFunction;
}

const validatorCache = new Map<string, CacheEntry>();
export function clearSchemaCache(): void {
	validatorCache.clear();
}

export function compileSchema(schemaPath: string, schemaText: string): ValidateFunction | null {
	try {
		const existing = validatorCache.get(schemaPath);
		const schema = JSON.parse(schemaText) as Record<string, unknown>;
		if (existing?.schemaText === schemaText) {
			if ((existing.validator as unknown as { $async?: boolean }).$async === true) return null;
			return existing.validator;
		}

		// Async ($async) schemas require promise-based validation with
		// revision-tagged stale-result rejection; this editor validates
		// synchronously, so refuse them with a clear diagnostic instead of
		// silently mishandling rejections.
		if (schema.$async === true) {
			console.warn("Data Editor: async ($async) schemas are not supported");
			return null;
		}

		const references = [...validatorCache.values()].filter(entry => entry.schemaId && entry.schemaId !== schema.$id && entry !== existing).map(entry => entry.schema);
		const validator = prepareSchema(schema, references);
		if ((validator as unknown as { $async?: boolean }).$async === true) {
			console.warn("Data Editor: async ($async) schemas are not supported");
			return null;
		}
		validatorCache.set(schemaPath, {
			schema,
			schemaText,
			schemaId: typeof schema.$id === "string" ? schema.$id : undefined,
			validator,
		});
		return validator;
	} catch (error) {
		console.warn("Data Editor: schema compile failed", error);
		return null;
	}
}

export function validateAgainstSchema(
	validator: ValidateFunction,
	data: unknown,
	format: DataFormat,
): NodeDiagnostic[] {
	let result: unknown;
	try {
		result = validator(data);
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		return [createDiagnostic({
			severity: "error",
			source: "schema",
			message: `Schema validation failed: ${detail}`,
			path: { format, segments: [] },
		})];
	}
	if (result !== null && typeof result === "object" && typeof (result as Promise<unknown>).then === "function") {
		return [createDiagnostic({
			severity: "error",
			source: "schema",
			message: "Async ($async) schemas are not supported by this editor",
			path: { format, segments: [] },
		})];
	}
	if (!validator.errors) return [];
	return validator.errors.map((e) => errorToDiagnostic(e, data, format));
}

function errorToDiagnostic(e: ErrorObject, data: unknown, format: DataFormat): NodeDiagnostic {
	const path = jsonPointerToPath(e.instancePath, data, format);
	if (e.keyword === "additionalProperties" && typeof e.params.additionalProperty === "string") {
		path.segments.push({ type: "key", key: e.params.additionalProperty });
	}
	const detail = formatErrorDetail(e);
	return createDiagnostic({
		severity: "error",
		source: "schema",
		message: detail,
		path,
	});
}

function formatErrorDetail(e: ErrorObject): string {
	const base = e.message ?? "Schema error";
	if (e.keyword === "enum" && Array.isArray(e.params?.allowedValues)) {
		return `${base}: ${(e.params.allowedValues as unknown[]).map((v) => JSON.stringify(v)).join(", ")}`;
	}
	if (e.keyword === "required" && typeof e.params.missingProperty === "string") {
		return `Missing required property "${String(e.params.missingProperty)}"`;
	}
	if (e.keyword === "additionalProperties" && typeof e.params.additionalProperty === "string") {
		return `Unexpected property ${JSON.stringify(e.params.additionalProperty)}`;
	}
	if (e.keyword === "type") {
		const types = e.params.type;
		if (typeof types === "string") return `Expected ${types}`;
		if (Array.isArray(types)) return `Expected ${types.join(" or ")}`;
	}
	return base;
}

function jsonPointerToPath(pointer: string, data: unknown, format: DataFormat): DataPath {
	if (pointer === "") return { format, segments: [] };
	const tokens = pointer.split("/").slice(1).map(decodeJsonPointerToken);
	let currentValue = data;
	const segments: DataPathSegment[] = tokens.map((token) => {
		const segment = Array.isArray(currentValue) && /^\d+$/.test(token)
			? { type: "index" as const, index: Number(token) }
			: { type: "key" as const, key: token };
		currentValue = getChildValue(currentValue, segment);
		return segment;
	});
	return { format, segments };
}

function getChildValue(value: unknown, segment: DataPathSegment): unknown {
	if (value === null || typeof value !== "object") return undefined;
	if (segment.type === "key") return (value as Record<string, unknown>)[segment.key];
	return (value as unknown[])[segment.index];
}

function decodeJsonPointerToken(token: string): string {
	return token.replace(/~1/g, "/").replace(/~0/g, "~");
}
