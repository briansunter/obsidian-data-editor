/** Explicit outcome of preparing a document session for teardown. */
export type CloseResult =
	| { kind: "saved"; revision: number }
	| { kind: "recovered"; recoveryId: string; reason: string }
	| { kind: "blocked"; reason: string };

export type PrepareUnloadFn = () => Promise<CloseResult>;

/**
 * How an open session handled new file contents written by something else.
 * - "adopted": the editor now shows (and treats as saved) the disk text.
 * - "kept-draft": the editor has unsaved edits; they are kept and the
 *   conflict is reported. The disk text is not the saved baseline.
 */
export type ExternalChangeOutcome = "adopted" | "kept-draft";

/**
 * `matchesBaseline` is true when disk again holds the last text this pane
 * saved or loaded (for example another app reverted its change).
 */
export type ExternalChangeFn = (diskText: string, matchesBaseline: boolean) => ExternalChangeOutcome;
