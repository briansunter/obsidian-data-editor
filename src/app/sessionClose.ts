/**
 * Testable close preparation for a document session.
 *
 * Invariant: teardown is allowed only after the latest revision is
 * persisted, durably recovered, or explicitly discarded. In particular:
 *
 * - A rejected close-time flush must still write a recovery copy; it must
 *   never bypass recovery by throwing past it.
 * - Validity is evaluated against the exact text being persisted, read
 *   together with source and revision AFTER the flush — never a boolean
 *   captured before an await during which the draft could change.
 * - This function never throws: every failure path returns a `CloseResult`.
 * - A `"blocked"` result means no durable copy exists and must not be
 *   treated as permission to destroy the draft.
 */

import type { CloseResult } from "./closeOutcome";
import { writeRecoveryCopy } from "./recoveryStore";

export interface SessionCloseDeps {
	filePath: string;
	sessionId: string;
	/**
	 * Evaluate a specific candidate text for persistability (parseable, or
	 * saving-invalid-source is allowed). Called after the flush against the
	 * latest draft so validity can never describe a different revision.
	 */
	canPersistSource: (source: string) => boolean;
	getRevision: () => number;
	getCurrentSource: () => string;
	getSavedSource: () => string;
	flush: () => Promise<void>;
	saveNow: (text: string) => Promise<void>;
}

/**
 * Baseline after a successful disk write is always what actually reached
 * disk — even when the editor has since moved on (slow save overtaken by
 * an undo, for example). Returning the stale previous baseline would mark
 * the editor falsely clean while disk holds a different version.
 */
export function nextSavedBaseline(_previous: string, diskText: string): string {
	return diskText;
}

function reasonOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export async function prepareSessionUnload(deps: SessionCloseDeps): Promise<CloseResult> {
	const { filePath, sessionId } = deps;
	const recover = (reason: string, draft: string): CloseResult => {
		try {
			const res = writeRecoveryCopy(filePath, draft, reason, sessionId);
			if (res.durable) return { kind: "recovered", recoveryId: res.id, reason };
			return { kind: "blocked", reason: `${reason} (no recovery copy could be persisted)` };
		} catch (error) {
			return { kind: "blocked", reason: `${reason}: ${reasonOf(error)}` };
		}
	};

	try {
		await deps.flush();
	} catch (error) {
		return recover(`Close-time save failed: ${reasonOf(error)}`, deps.getCurrentSource());
	}

	// Atomic candidate: source, baseline, validity, and revision are all
	// read after the flush so they describe the same revision.
	const current = deps.getCurrentSource();
	if (current === deps.getSavedSource()) {
		// "Current document is clean" says nothing about a separate,
		// unresolved recovery draft — never clear recovery records here.
		return { kind: "saved", revision: deps.getRevision() };
	}
	if (!deps.canPersistSource(current)) {
		return recover(
			"Unsaved source is invalid and saving invalid source is disabled",
			current,
		);
	}
	try {
		await deps.saveNow(current);
	} catch (error) {
		return recover(reasonOf(error), deps.getCurrentSource());
	}
	if (deps.getCurrentSource() !== deps.getSavedSource()) {
		return recover(
			"Document changed during close; latest draft preserved as recovery copy",
			deps.getCurrentSource(),
		);
	}
	return { kind: "saved", revision: deps.getRevision() };
}
