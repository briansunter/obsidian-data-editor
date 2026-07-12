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

const URI_COMPONENT_SAFE = (codePoint: number): boolean =>
	(codePoint >= 0x41 && codePoint <= 0x5a) ||
	(codePoint >= 0x61 && codePoint <= 0x7a) ||
	(codePoint >= 0x30 && codePoint <= 0x39) ||
	codePoint === 0x2d ||
	codePoint === 0x5f ||
	codePoint === 0x2e ||
	codePoint === 0x21 ||
	codePoint === 0x7e ||
	codePoint === 0x2a ||
	codePoint === 0x27 ||
	codePoint === 0x28 ||
	codePoint === 0x29;

const HEX = "0123456789ABCDEF";

function appendPercentByte(result: string, byte: number): string {
	return result + "%" + HEX[(byte >> 4) & 0x0f] + HEX[byte & 0x0f];
}

/**
 * Encode a key using encodeURIComponent semantics, including for strings that
 * contain lone UTF-16 surrogates. `encodeURIComponent` throws for those
 * strings, but they are valid JavaScript strings (and can come from JSON
 * escape sequences). Lone surrogates are encoded as their UTF-8 code-unit
 * representation, which cannot collide with any well-formed Unicode scalar.
 */
function encodeCanonicalKey(key: string): string {
	try {
		// Keep the established IDs for ordinary, well-formed keys.
		return encodeURIComponent(key);
	} catch {
		let encoded = "";
		for (let i = 0; i < key.length; i++) {
			const first = key.charCodeAt(i);
			let codePoint = first;
			if (first >= 0xd800 && first <= 0xdbff && i + 1 < key.length) {
				const second = key.charCodeAt(i + 1);
				if (second >= 0xdc00 && second <= 0xdfff) {
					codePoint = 0x10000 + ((first - 0xd800) << 10) + (second - 0xdc00);
					i++;
				}
			}

			if (URI_COMPONENT_SAFE(codePoint)) {
				encoded += String.fromCodePoint(codePoint);
			} else if (codePoint <= 0x7f) {
				encoded = appendPercentByte(encoded, codePoint);
			} else if (codePoint <= 0x7ff) {
				encoded = appendPercentByte(encoded, 0xc0 | (codePoint >> 6));
				encoded = appendPercentByte(encoded, 0x80 | (codePoint & 0x3f));
			} else if (codePoint <= 0xffff) {
				encoded = appendPercentByte(encoded, 0xe0 | (codePoint >> 12));
				encoded = appendPercentByte(encoded, 0x80 | ((codePoint >> 6) & 0x3f));
				encoded = appendPercentByte(encoded, 0x80 | (codePoint & 0x3f));
			} else {
				encoded = appendPercentByte(encoded, 0xf0 | (codePoint >> 18));
				encoded = appendPercentByte(encoded, 0x80 | ((codePoint >> 12) & 0x3f));
				encoded = appendPercentByte(encoded, 0x80 | ((codePoint >> 6) & 0x3f));
				encoded = appendPercentByte(encoded, 0x80 | (codePoint & 0x3f));
			}
		}
		return encoded;
	}
}

export function pathToCanonicalId(path: DataPath): string {
	if (path.segments.length === 0) return ROOT_ID;
	const parts: string[] = [];
	for (const seg of path.segments) {
		// Encode the key so values containing "/" or ":" cannot collide with
		// the segment-prefix syntax (e.g. a key "a/k:b" must not look like nested keys "a","b").
		if (seg.type === "key") parts.push(`k:${encodeCanonicalKey(seg.key)}`);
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
