export const VIEW_TYPE_DATA_EDITOR = "data-editor";

export type DataFormat = "json" | "yaml";

export function detectFormat(extension: string): DataFormat {
	const ext = extension.toLowerCase();
	if (ext === "yaml" || ext === "yml") return "yaml";
	return "json";
}
