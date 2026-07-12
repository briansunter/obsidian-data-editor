export type FileSaveResolution = "write" | "already-current";

export class ExternalFileConflictError extends Error {
	constructor() {
		super("File changed outside Data Editor. Reload the file or copy your local source before saving again.");
		this.name = "ExternalFileConflictError";
	}
}

/** Decide whether a local snapshot may replace the current vault contents. */
export function resolveFileSave(
	baseline: string,
	currentDiskSource: string,
	nextSource: string,
): FileSaveResolution {
	if (currentDiskSource === nextSource) return "already-current";
	if (currentDiskSource === baseline) return "write";
	throw new ExternalFileConflictError();
}
