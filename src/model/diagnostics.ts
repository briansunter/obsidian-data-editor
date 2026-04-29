import type { DataPath } from "./path";

export type DiagnosticSeverity = "error" | "warning" | "info";
export type DiagnosticSource = "parser" | "schema" | "semantic" | "operation";

export interface SourceLocation {
	line?: number;
	column?: number;
	offset?: number;
}

export interface NodeDiagnostic {
	id: string;
	severity: DiagnosticSeverity;
	source: DiagnosticSource;
	message: string;
	path?: DataPath;
	location?: SourceLocation;
}

let nextDiagnosticId = 0;

export function createDiagnostic(input: Omit<NodeDiagnostic, "id">): NodeDiagnostic {
	nextDiagnosticId += 1;
	return { id: `diag-${nextDiagnosticId}`, ...input };
}
