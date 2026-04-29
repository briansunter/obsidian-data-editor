import type { DataFormat } from "../view/viewTypes";

export type DataPathSegment =
	| { type: "key"; key: string }
	| { type: "index"; index: number }
	| { type: "document"; index: number };

export interface DataPath {
	format: DataFormat;
	segments: DataPathSegment[];
}

export const ROOT_ID = "$";

export function pathRoot(format: DataFormat): DataPath {
	return { format, segments: [] };
}

export function pathAppend(path: DataPath, segment: DataPathSegment): DataPath {
	return { format: path.format, segments: [...path.segments, segment] };
}

export function pathParent(path: DataPath): DataPath | null {
	if (path.segments.length === 0) return null;
	return { format: path.format, segments: path.segments.slice(0, -1) };
}

export function pathLast(path: DataPath): DataPathSegment | null {
	if (path.segments.length === 0) return null;
	return path.segments[path.segments.length - 1] ?? null;
}

export function pathEquals(a: DataPath, b: DataPath): boolean {
	if (a.format !== b.format) return false;
	if (a.segments.length !== b.segments.length) return false;
	for (let i = 0; i < a.segments.length; i++) {
		const sa = a.segments[i];
		const sb = b.segments[i];
		if (!sa || !sb) return false;
		if (sa.type !== sb.type) return false;
		if (sa.type === "key" && sb.type === "key" && sa.key !== sb.key) return false;
		if (sa.type === "index" && sb.type === "index" && sa.index !== sb.index) return false;
		if (sa.type === "document" && sb.type === "document" && sa.index !== sb.index) return false;
	}
	return true;
}

export function pathToCanonicalId(path: DataPath): string {
	if (path.segments.length === 0) return ROOT_ID;
	const parts: string[] = [];
	for (const seg of path.segments) {
		// Encode the key so values containing "/" or ":" cannot collide with
		// the segment-prefix syntax (e.g. a key "a/k:b" must not look like nested keys "a","b").
		if (seg.type === "key") parts.push(`k:${encodeURIComponent(seg.key)}`);
		else if (seg.type === "index") parts.push(`i:${seg.index}`);
		else parts.push(`d:${seg.index}`);
	}
	return ROOT_ID + "/" + parts.join("/");
}

function encodeJsonPointerToken(s: string): string {
	return s.replace(/~/g, "~0").replace(/\//g, "~1");
}

export function pathToJsonPointer(path: DataPath): string {
	const tokens: string[] = [];
	for (const seg of path.segments) {
		if (seg.type === "document") continue;
		if (seg.type === "key") tokens.push(encodeJsonPointerToken(seg.key));
		else tokens.push(String(seg.index));
	}
	if (tokens.length === 0) return "";
	return "/" + tokens.join("/");
}

const SAFE_KEY = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export function pathToDotPath(path: DataPath): string {
	let result = "";
	for (const seg of path.segments) {
		if (seg.type === "key") {
			if (SAFE_KEY.test(seg.key)) {
				result += result === "" ? seg.key : `.${seg.key}`;
			} else {
				result += `[${JSON.stringify(seg.key)}]`;
			}
		} else if (seg.type === "index") {
			result += `[${seg.index}]`;
		} else {
			result += `[doc:${seg.index}]`;
		}
	}
	return result === "" ? "$" : result;
}

export function isAncestorOf(maybeAncestor: DataPath, descendant: DataPath): boolean {
	if (maybeAncestor.format !== descendant.format) return false;
	if (maybeAncestor.segments.length >= descendant.segments.length) return false;
	for (let i = 0; i < maybeAncestor.segments.length; i++) {
		const a = maybeAncestor.segments[i];
		const b = descendant.segments[i];
		if (!a || !b) return false;
		if (a.type !== b.type) return false;
		if (a.type === "key" && b.type === "key" && a.key !== b.key) return false;
		if (a.type === "index" && b.type === "index" && a.index !== b.index) return false;
		if (a.type === "document" && b.type === "document" && a.index !== b.index) return false;
	}
	return true;
}
