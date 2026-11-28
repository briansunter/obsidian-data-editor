import { useMemo } from "react";
import type { DataDocumentAdapter, ParsedDocument } from "../adapters/DataDocumentAdapter";
import { EMPTY_SEARCH, findSearchMatches, MAX_EXPAND_ALL_DEPTH, MAX_SEARCH_ROWS } from "./treeState";

/** Reuse the adapter projection while typing. YAML aliases stay leaves. */
export function useTreeSearch(adapter: DataDocumentAdapter | null, document: ParsedDocument | null, query: string) {
	const active = query.trim().length > 0;
	const projection = useMemo(() => {
		if (!active || !adapter || !document || document.treeSupported === false) return null;
		let truncated = false;
		const rows = adapter.buildTree(document, (row) => {
			if (row.depth < MAX_EXPAND_ALL_DEPTH) return true;
			truncated = true;
			return false;
		}, MAX_SEARCH_ROWS + 1);
		return { rows, truncated };
	}, [active, adapter, document]);

	return useMemo(() => {
		if (!projection) return EMPTY_SEARCH;
		const result = findSearchMatches(projection.rows, query);
		return projection.truncated ? { ...result, partial: true } : result;
	}, [projection, query]);
}
