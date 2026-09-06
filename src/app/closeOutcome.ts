/** Explicit outcome of preparing a document session for teardown. */
export type CloseResult =
	| { kind: "saved"; revision: number }
	| { kind: "recovered"; recoveryId: string; reason: string }
	| { kind: "blocked"; reason: string };

export type PrepareUnloadFn = () => Promise<CloseResult>;
