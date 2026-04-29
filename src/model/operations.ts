import type { DataPath } from "./path";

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
