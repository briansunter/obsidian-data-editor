import type { DataPath } from "./path";
import { parseLosslessNumber } from "./numericFidelity";

export type StructuredScalar = string | number | boolean | null;
export type StructuredValue = StructuredScalar | StructuredValue[] | { [key: string]: StructuredValue };
export type StructuredValueType = "string" | "number" | "boolean" | "null" | "object" | "array";

export type InsertPosition = "before" | "after" | "child-start" | "child-end";

export type DataOperation =
	| { type: "set-value"; path: DataPath; value: StructuredValue }
	| { type: "rename-key"; path: DataPath; nextKey: string }
	| {
			type: "insert-child";
			parentPath: DataPath;
			position: InsertPosition;
			referencePath?: DataPath;
			key?: string;
			value: StructuredValue;
	  }
	| { type: "delete-node"; path: DataPath }
	| { type: "duplicate-node"; path: DataPath }
	| { type: "move-node"; path: DataPath; direction: "up" | "down" }
	| { type: "convert-node"; path: DataPath; nextType: StructuredValueType };

export function emptyValueForType(t: StructuredValueType): StructuredValue {
	switch (t) {
		case "string":
			return "";
		case "number":
			return 0;
		case "boolean":
			return false;
		case "null":
			return null;
		case "object":
			return {};
		case "array":
			return [];
	}
}

function classifyScalar(value: unknown): StructuredValueType {
	if (value === null) return "null";
	if (Array.isArray(value)) return "array";
	if (typeof value === "object") return "object";
	if (typeof value === "string") return "string";
	if (typeof value === "number") return "number";
	if (typeof value === "boolean") return "boolean";
	return "null";
}

export interface PreservedConversion {
	value: StructuredValue;
	/** True when the conversion discarded scalar content or children. */
	lossy: boolean;
}

/**
 * Shared scalar conversion rules for JSON and YAML convert-node.
 * Same-type conversion is an identity operation. Scalar-to-scalar
 * conversions preserve content where a lossless mapping exists
 * (42 <-> "42", true <-> "true", 1/0 <-> boolean); anything without a
 * faithful mapping either throws (explicit refusal) or falls back to an
 * empty value flagged as lossy so callers can warn.
 */
export function convertScalarPreserving(value: unknown, nextType: StructuredValueType): PreservedConversion {
	const current = classifyScalar(value);
	if (current === nextType) {
		const v = value as StructuredValue;
		if (v !== null && typeof v === "object") {
			return { value: JSON.parse(JSON.stringify(v)) as StructuredValue, lossy: false };
		}
		return { value: v, lossy: false };
	}
	if (current === "number" && nextType === "string") return { value: Object.is(value, -0) ? "-0" : String(value), lossy: false };
	if (current === "boolean" && nextType === "string") return { value: String(value), lossy: false };
	if (current === "boolean" && nextType === "number") return { value: (value as boolean) ? 1 : 0, lossy: false };
	if (current === "number" && nextType === "boolean") {
		return { value: value !== 0, lossy: !Object.is(value, 0) && value !== 1 };
	}
	if (current === "string" && nextType === "number") {
		try {
			const number = parseLosslessNumber(value as string);
			return { value: number, lossy: value !== (Object.is(number, -0) ? "-0" : String(number)) };
		} catch {
			throw new Error(`Cannot convert ${JSON.stringify(value)} to a number without data loss`);
		}
	}
	if (current === "string" && nextType === "boolean") {
		const s = String(value).trim().toLowerCase();
		if (s === "true") return { value: true, lossy: value !== s };
		if (s === "false") return { value: false, lossy: value !== s };
		throw new Error(`Cannot convert ${JSON.stringify(value)} to a boolean without data loss`);
	}
	if (current === "null") {
		return { value: emptyValueForType(nextType), lossy: false };
	}
	return { value: emptyValueForType(nextType), lossy: true };
}
