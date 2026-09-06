import type { NodeDiagnostic } from "./diagnostics";

/** Minimal text-document surface needed for diagnostic navigation. */
export interface TextDocumentSnapshot {
	readonly length: number;
	readonly lines: number;
	line(n: number): { readonly from: number; readonly length: number };
}

export function locationToOffset(
	loc: NodeDiagnostic["location"],
	doc: TextDocumentSnapshot,
): number | undefined {
	if (!loc) return undefined;
	if (loc.offset !== undefined) {
		return Math.max(0, Math.min(doc.length, loc.offset));
	}
	if (loc.line !== undefined) {
		const ln = Math.max(1, Math.min(doc.lines, loc.line));
		const line = doc.line(ln);
		// Clamp against this line's end so an oversized column cannot spill
		// into a subsequent line.
		const col = Math.max(0, Math.min(line.length, (loc.column ?? 1) - 1));
		return line.from + col;
	}
	return undefined;
}
