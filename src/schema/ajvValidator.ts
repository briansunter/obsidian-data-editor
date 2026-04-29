import Ajv, { type ErrorObject, type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";
import { createDiagnostic, type NodeDiagnostic } from "../model/diagnostics";
import type { DataFormat } from "../view/viewTypes";
import type { DataPath, DataPathSegment } from "../model/path";

interface CacheEntry {
	hash: string;
	validator: ValidateFunction;
}

const validatorCache = new Map<string, CacheEntry>();
let ajv: Ajv | null = null;

function getAjv(): Ajv {
	if (!ajv) {
		ajv = new Ajv({ allErrors: true, strict: false });
		addFormats(ajv);
	}
	return ajv;
}

export function clearSchemaCache(): void {
	validatorCache.clear();
	ajv = null;
}

function hashString(s: string): string {
	let h = 5381;
	for (let i = 0; i < s.length; i++) {
		h = (h * 33) ^ s.charCodeAt(i);
	}
	return h.toString(36);
}

export function compileSchema(schemaPath: string, schemaText: string): ValidateFunction | null {
	try {
		const hash = hashString(schemaText);
		const existing = validatorCache.get(schemaPath);
		if (existing && existing.hash === hash) return existing.validator;
		const schema = JSON.parse(schemaText) as Record<string, unknown>;
		const validator = getAjv().compile(schema);
		validatorCache.set(schemaPath, { hash, validator });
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
	validator(data);
	if (!validator.errors) return [];
	return validator.errors.map((e) => errorToDiagnostic(e, format));
}

function errorToDiagnostic(e: ErrorObject, format: DataFormat): NodeDiagnostic {
	const path = jsonPointerToPath(e.instancePath, format);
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
	if (e.keyword === "required" && e.params?.missingProperty) {
		return `Missing required property "${String(e.params.missingProperty)}"`;
	}
	if (e.keyword === "type" && e.params?.type) {
		return `Expected ${String(e.params.type)}`;
	}
	return base;
}

function jsonPointerToPath(pointer: string, format: DataFormat): DataPath | undefined {
	if (pointer === "" || pointer === "/") return { format, segments: [] };
	const tokens = pointer.split("/").slice(1).map(decodeJsonPointerToken);
	const segments: DataPathSegment[] = tokens.map((t) => {
		if (/^\d+$/.test(t)) return { type: "index", index: Number(t) };
		return { type: "key", key: t };
	});
	return { format, segments };
}

function decodeJsonPointerToken(token: string): string {
	return token.replace(/~1/g, "/").replace(/~0/g, "~");
}
