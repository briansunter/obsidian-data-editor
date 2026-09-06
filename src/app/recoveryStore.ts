/**
 * Recovery copies for dirty drafts that cannot be persisted normally.
 *
 * Durability contract (callers must honor it):
 * - `writeRecoveryCopy` returns `{ durable: true }` only when the record
 *   reached persistent storage. A volatile memory fallback keeps the draft
 *   while the process lives, but must NOT authorize destructive teardown.
 * - Records carry a per-mount `sessionId` so two panes with divergent
 *   drafts for the same file do not overwrite each other. Reads return the
 *   newest record across sessions and backends (a stale persistent record
 *   never shadows a newer fallback copy).
 * - Records have their own lifecycle: they are removed only by explicit
 *   discard (`clearAllRecoveryCopies`) or when their exact content reaches
 *   disk (`clearRecoveryForText`). A clean editor baseline never implies
 *   that a separate recovery draft is obsolete.
 */

export interface RecoveryRecord {
	filePath: string;
	sessionId: string;
	source: string;
	savedAt: number;
	reason: string;
}

export interface RecoveryWriteResult {
	id: string;
	durable: boolean;
}

const KEY_PREFIX = "obsidian-data-editor:recovery:";

/** Key shape used before per-session records were introduced. */
const LEGACY_SESSION_ID = "legacy-migrated";

function recoveryKey(filePath: string, sessionId: string): string {
	return `${KEY_PREFIX}${filePath}:${sessionId}`;
}

function legacyKey(filePath: string): string {
	return `${KEY_PREFIX}${filePath}`;
}

function storage(): Storage | null {
	try {
		// eslint-disable-next-line no-restricted-globals
		if (typeof localStorage !== "undefined") return globalThis.localStorage;
	} catch {
		return null;
	}
	return null;
}

const memoryFallback = new Map<string, RecoveryRecord>();

function readStoredRecord(store: Storage, key: string): RecoveryRecord | null {
	try {
		const raw = store.getItem(key);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as Partial<RecoveryRecord>;
		if (
			typeof parsed.filePath !== "string" ||
			typeof parsed.sessionId !== "string" ||
			typeof parsed.source !== "string" ||
			typeof parsed.savedAt !== "number"
		) {
			return null;
		}
		return {
			filePath: parsed.filePath,
			sessionId: parsed.sessionId,
			source: parsed.source,
			savedAt: parsed.savedAt,
			reason: typeof parsed.reason === "string" ? parsed.reason : "",
		};
	} catch {
		return null;
	}
}

function storedKeysForFile(store: Storage, filePath: string): string[] {
	const prefix = `${KEY_PREFIX}${filePath}:`;
	const out: string[] = [];
	try {
		for (let i = 0; i < store.length; i++) {
			const key = store.key(i);
			if (key && key.startsWith(prefix)) out.push(key);
		}
	} catch {
		// Storage enumeration unavailable; fall back to what we have.
	}
	return out;
}

function memoryKeysForFile(filePath: string): string[] {
	const prefix = `${KEY_PREFIX}${filePath}:`;
	return [...memoryFallback.keys()].filter((key) => key.startsWith(prefix));
}

function newestOf(records: Array<RecoveryRecord | null>): RecoveryRecord | null {
	let best: RecoveryRecord | null = null;
	for (const record of records) {
		if (record && (!best || record.savedAt >= best.savedAt)) best = record;
	}
	return best;
}

export function writeRecoveryCopy(
	filePath: string,
	source: string,
	reason: string,
	sessionId: string,
): RecoveryWriteResult {
	const record: RecoveryRecord = { filePath, sessionId, source, savedAt: Date.now(), reason };
	const key = recoveryKey(filePath, sessionId);
	const store = storage();
	if (store) {
		try {
			store.setItem(key, JSON.stringify(record));
			return { id: key, durable: true };
		} catch {
			// Fall through to the volatile memory fallback below.
		}
	}
	memoryFallback.set(key, record);
	return { id: `memory:${key}`, durable: false };
}

interface LegacyRecord {
	filePath: string;
	source: string;
	savedAt: number;
	reason?: string;
}

function readLegacyRecord(store: Storage, filePath: string): LegacyRecord | null {
	try {
		const raw = store.getItem(legacyKey(filePath));
		if (!raw) return null;
		const parsed = JSON.parse(raw) as Partial<LegacyRecord>;
		if (
			typeof parsed.filePath !== "string" ||
			typeof parsed.source !== "string" ||
			typeof parsed.savedAt !== "number"
		) {
			return null;
		}
		return {
			filePath: parsed.filePath,
			source: parsed.source,
			savedAt: parsed.savedAt,
			reason: typeof parsed.reason === "string" ? parsed.reason : "",
		};
	} catch {
		return null;
	}
}

/**
 * Upgrade path for drafts stored by the previous recovery format (one key
 * per file, no session identity). The legacy record is validated, copied
 * to a versioned session key, and only then removed — and only when the
 * replacement write is durable. A failed migration leaves the legacy copy
 * in place and still returns it, so the draft stays discoverable.
 */
function migrateLegacyRecord(store: Storage, filePath: string): RecoveryRecord | null {
	const legacy = readLegacyRecord(store, filePath);
	if (!legacy) return null;
	const migrated: RecoveryRecord = {
		filePath: legacy.filePath,
		sessionId: LEGACY_SESSION_ID,
		source: legacy.source,
		savedAt: legacy.savedAt,
		reason: legacy.reason ?? "",
	};
	try {
		store.setItem(recoveryKey(filePath, LEGACY_SESSION_ID), JSON.stringify(migrated));
	} catch {
		return { ...migrated };
	}
	try {
		store.removeItem(legacyKey(filePath));
	} catch {
		// Replacement is durable; a leftover legacy key is harmless because
		// reads prefer the newest record and migration is idempotent.
	}
	return migrated;
}

export function readRecoveryCopy(filePath: string): RecoveryRecord | null {
	const store = storage();
	const candidates: Array<RecoveryRecord | null> = [];
	if (store) {
		for (const key of storedKeysForFile(store, filePath)) {
			candidates.push(readStoredRecord(store, key));
		}
		candidates.push(migrateLegacyRecord(store, filePath));
	}
	for (const key of memoryKeysForFile(filePath)) {
		candidates.push(memoryFallback.get(key) ?? null);
	}
	return newestOf(candidates);
}

/**
 * Remove only the recovery record(s) whose content just reached disk.
 * A pane acknowledging its own save must not delete another pane's
 * divergent draft, and saving unrelated content must not clear anything.
 */
export function clearRecoveryForText(filePath: string, diskText: string): void {
	const store = storage();
	if (store) {
		for (const key of storedKeysForFile(store, filePath)) {
			try {
				if (readStoredRecord(store, key)?.source === diskText) store.removeItem(key);
			} catch {
				// Ignore storage failures on cleanup.
			}
		}
	}
	for (const key of memoryKeysForFile(filePath)) {
		if (memoryFallback.get(key)?.source === diskText) memoryFallback.delete(key);
	}
}

/**
 * Discard exactly one displayed recovery record, addressed by its session
 * identity. Other panes' records for the same file survive. A leftover
 * legacy record holding the same content is removed with it; an unrelated
 * legacy draft is left alone.
 */
export function discardRecoveryRecord(filePath: string, sessionId: string, source: string): void {
	const key = recoveryKey(filePath, sessionId);
	const store = storage();
	if (store) {
		try {
			store.removeItem(key);
		} catch {
			// Ignore storage failures on cleanup.
		}
		try {
			if (readLegacyRecord(store, filePath)?.source === source) {
				store.removeItem(legacyKey(filePath));
			}
		} catch {
			// Ignore storage failures on cleanup.
		}
	}
	if (memoryFallback.get(key)?.source === source || memoryFallback.has(key)) {
		memoryFallback.delete(key);
	}
}

/** Explicit user discard-all (or test teardown): remove every record for the file. */
export function clearAllRecoveryCopies(filePath: string): void {
	const store = storage();
	if (store) {
		for (const key of storedKeysForFile(store, filePath)) {
			try {
				store.removeItem(key);
			} catch {
				// Ignore storage failures on cleanup.
			}
		}
		try {
			store.removeItem(legacyKey(filePath));
		} catch {
			// Ignore storage failures on cleanup.
		}
	}
	for (const key of memoryKeysForFile(filePath)) memoryFallback.delete(key);
}
