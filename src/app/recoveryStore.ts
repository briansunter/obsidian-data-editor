/**
 * Recovery copies for dirty drafts that cannot be persisted normally.
 *
 * Durability contract (callers must honor it):
 * - `writeRecoveryCopy` returns `{ durable: true }` only when the record
 *   reached persistent storage. A volatile memory fallback keeps the draft
 *   while the process lives, but must NOT authorize destructive teardown.
 * - Records carry a per-mount `sessionId` plus an immutable per-write `rev`
 *   so two panes do not collide and a stale UI decision cannot delete a
 *   newer version of the same session's draft.
 * - Reads return the newest record across sessions and backends; ties break
 *   toward persistent storage. A stored record is only trusted for a file
 *   when its decoded `filePath` matches (key prefixes alone can be
 *   ambiguous, e.g. `a.json` vs `a.json:copy.json`).
 * - Records have their own lifecycle: they are removed only by explicit
 *   per-record discard, by content-match when that content reaches disk, or
 *   by explicit discard-all. A clean editor baseline never implies that a
 *   separate recovery draft is obsolete.
 */

export interface RecoveryRecord {
	filePath: string;
	sessionId: string;
	/** Immutable identity of this exact write; discard must match it. */
	rev: string;
	/**
	 * Process-wide monotonic write order. Breaks wall-clock ties (two
	 * writes in the same millisecond) so "newest" is well-defined.
	 */
	seq: number;
	source: string;
	savedAt: number;
	reason: string;
}

export interface RecoveryWriteResult {
	id: string;
	durable: boolean;
	rev: string;
}

const KEY_PREFIX = "obsidian-data-editor:recovery:";

/** Key shape used before per-session records were introduced. */
const LEGACY_SESSION_ID = "legacy-migrated";

let vaultScope: string | null = null;

/**
 * Isolate records per vault when the host shares one storage backend
 * across vaults. Unset by default (current behavior); the view sets it
 * from the vault name when available. Reads always include unscoped keys
 * so drafts written before scoping remain discoverable.
 */
/** Scope name for a vault, or null when the host does not report one. */
export function recoveryScopeForVault(vault: unknown): string | null {
	const named = vault as { getName?: () => unknown } | null;
	const name = named && typeof named.getName === "function" ? named.getName() : null;
	return typeof name === "string" && name.length > 0 ? name : null;
}

export function setRecoveryVaultScope(scope: string | null): void {
	vaultScope = scope;
}

function encodeScope(scope: string): string {
	return encodeURIComponent(scope).replace(/%/g, "~");
}

function keySpaces(): string[] {
	if (vaultScope === null) return [KEY_PREFIX];
	return [`${KEY_PREFIX}v/${encodeScope(vaultScope)}/`, KEY_PREFIX];
}

let revSeq = 0;

function nextRev(savedAt: number): { rev: string; seq: number } {
	revSeq += 1;
	return { rev: `${savedAt.toString(36)}-${revSeq.toString(36)}`, seq: revSeq };
}

function recoveryKey(filePath: string, sessionId: string): string {
	return `${keySpaces()[0] ?? KEY_PREFIX}${filePath}:${sessionId}`;
}

function legacyKeys(filePath: string): string[] {
	return keySpaces().map((prefix) => `${prefix}${filePath}`);
}

function storage(): Storage | null {
	try {
		return window.localStorage ?? null;
	} catch {
		return null;
	}
}

const memoryFallback = new Map<string, RecoveryRecord>();

function isRecordShape(value: unknown): value is RecoveryRecord {
	if (typeof value !== "object" || value === null) return false;
	const record = value as Record<string, unknown>;
	return (
		typeof record.filePath === "string" &&
		typeof record.sessionId === "string" &&
		typeof record.source === "string" &&
		typeof record.savedAt === "number"
	);
}

function toRecord(filePath: string, parsed: Partial<RecoveryRecord> & { reason?: unknown }): RecoveryRecord | null {
	if (!isRecordShape(parsed)) return null;
	// A stored record is only trusted for the requested file when its
	// decoded identity matches; raw key prefixes alone can be ambiguous.
	if (parsed.filePath !== filePath) return null;
	return {
		filePath: parsed.filePath,
		sessionId: parsed.sessionId,
		rev: typeof parsed.rev === "string" ? parsed.rev : `norev-${parsed.savedAt}`,
		seq: typeof parsed.seq === "number" ? parsed.seq : 0,
		source: parsed.source,
		savedAt: parsed.savedAt,
		reason: typeof parsed.reason === "string" ? parsed.reason : "",
	};
}

function readStoredRecord(store: Storage, key: string, filePath: string): RecoveryRecord | null {
	try {
		const raw = store.getItem(key);
		if (!raw) return null;
		return toRecord(filePath, JSON.parse(raw) as Partial<RecoveryRecord>);
	} catch {
		return null;
	}
}

function storedKeysForFile(store: Storage, filePath: string): string[] {
	const prefixes = keySpaces().map((space) => `${space}${filePath}:`);
	const out: string[] = [];
	try {
		for (let i = 0; i < store.length; i++) {
			const key = store.key(i);
			if (key && prefixes.some((prefix) => key.startsWith(prefix))) out.push(key);
		}
	} catch {
		// Storage enumeration unavailable; fall back to what we have.
	}
	return out;
}

function memoryKeysForFile(filePath: string): string[] {
	const prefixes = keySpaces().map((space) => `${space}${filePath}:`);
	return [...memoryFallback.keys()].filter((key) =>
		prefixes.some((prefix) => key.startsWith(prefix)),
	);
}

function betterCandidate(
	current: { record: RecoveryRecord; durable: boolean } | null,
	next: { record: RecoveryRecord; durable: boolean } | null,
): { record: RecoveryRecord; durable: boolean } | null {
	if (!next) return current;
	if (!current) return next;
	if (next.record.savedAt !== current.record.savedAt) {
		return next.record.savedAt > current.record.savedAt ? next : current;
	}
	// Wall-clock tie: the later write (higher sequence) wins, so a durable
	// update never loses to its own superseded fallback.
	if (next.record.seq !== current.record.seq) {
		return next.record.seq > current.record.seq ? next : current;
	}
	if (next.durable !== current.durable) return next.durable ? next : current;
	return next;
}

export function writeRecoveryCopy(
	filePath: string,
	source: string,
	reason: string,
	sessionId: string,
): RecoveryWriteResult {
	const savedAt = Date.now();
	const identity = nextRev(savedAt);
	const record: RecoveryRecord = {
		filePath,
		sessionId,
		rev: identity.rev,
		seq: identity.seq,
		source,
		savedAt,
		reason,
	};
	const key = recoveryKey(filePath, sessionId);
	const store = storage();
	if (store) {
		try {
			store.setItem(key, JSON.stringify(record));
			// A durable write supersedes any volatile fallback for the key.
			memoryFallback.delete(key);
			return { id: key, durable: true, rev: record.rev };
		} catch {
			// Fall through to the volatile memory fallback below.
		}
	}
	memoryFallback.set(key, record);
	return { id: `memory:${key}`, durable: false, rev: record.rev };
}

interface LegacyRecord {
	filePath: string;
	source: string;
	savedAt: number;
	reason?: string;
}

function readLegacyRecord(store: Storage, filePath: string): LegacyRecord | null {
	for (const key of legacyKeys(filePath)) {
		try {
			const raw = store.getItem(key);
			if (!raw) continue;
			const parsed = JSON.parse(raw) as Partial<LegacyRecord>;
			if (
				typeof parsed.filePath !== "string" ||
				typeof parsed.source !== "string" ||
				typeof parsed.savedAt !== "number" ||
				parsed.filePath !== filePath
			) {
				continue;
			}
			return {
				filePath: parsed.filePath,
				source: parsed.source,
				savedAt: parsed.savedAt,
				reason: typeof parsed.reason === "string" ? parsed.reason : "",
			};
		} catch {
			continue;
		}
	}
	return null;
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
	const savedAt = legacy.savedAt;
	const identity = nextRev(savedAt);
	const migrated: RecoveryRecord = {
		filePath: legacy.filePath,
		sessionId: LEGACY_SESSION_ID,
		rev: identity.rev,
		seq: 0,
		source: legacy.source,
		savedAt,
		reason: legacy.reason ?? "",
	};
	try {
		store.setItem(recoveryKey(filePath, LEGACY_SESSION_ID), JSON.stringify(migrated));
	} catch {
		return { ...migrated };
	}
	try {
		for (const key of legacyKeys(filePath)) store.removeItem(key);
	} catch {
		// Replacement is durable; a leftover legacy key is harmless because
		// reads prefer the newest record and migration is idempotent.
	}
	return migrated;
}

interface BackendCandidate {
	record: RecoveryRecord;
	durable: boolean;
	remove: () => void;
}

function collectCandidates(filePath: string): BackendCandidate[] {
	const out: BackendCandidate[] = [];
	const store = storage();
	if (store) {
		const removeStored = (key: string): void => {
			try {
				store.removeItem(key);
			} catch {
				// Ignore storage failures on cleanup.
			}
		};
		for (const key of storedKeysForFile(store, filePath)) {
			const record = readStoredRecord(store, key, filePath);
			if (record) out.push({ record, durable: true, remove: () => removeStored(key) });
		}
		const migrated = migrateLegacyRecord(store, filePath);
		if (migrated) {
			out.push({
				record: migrated,
				durable: true,
				remove: () => removeStored(recoveryKey(filePath, migrated.sessionId)),
			});
		}
	}
	for (const key of memoryKeysForFile(filePath)) {
		const record = memoryFallback.get(key) ?? null;
		if (record && record.filePath === filePath) {
			out.push({ record, durable: false, remove: () => memoryFallback.delete(key) });
		}
	}
	return out;
}

/**
 * Newest replica within one session's version chain. Successive writes
 * from the same pane are versions of a single logical draft, not
 * independent recoveries.
 */
function currentOfSession(replicas: BackendCandidate[]): BackendCandidate | null {
	let winner: BackendCandidate | null = null;
	for (const replica of replicas) {
		const next = betterCandidate(
			winner ? { record: winner.record, durable: winner.durable } : null,
			{ record: replica.record, durable: replica.durable },
		);
		winner = next && next.record === replica.record ? replica : winner;
	}
	return winner;
}

/**
 * Reduce backend replicas to one current version per session.
 * Other sessions are untouched.
 */
function currentPerSession(filePath: string): Map<string, BackendCandidate> {
	const bySession = new Map<string, BackendCandidate[]>();
	for (const candidate of collectCandidates(filePath)) {
		const list = bySession.get(candidate.record.sessionId) ?? [];
		list.push(candidate);
		bySession.set(candidate.record.sessionId, list);
	}
	const current = new Map<string, BackendCandidate>();
	for (const [sessionId, replicas] of bySession) {
		const winner = currentOfSession(replicas);
		if (winner) current.set(sessionId, winner);
	}
	return current;
}

export function readRecoveryCopy(filePath: string): RecoveryRecord | null {
	let best: { record: RecoveryRecord; durable: boolean } | null = null;
	for (const candidate of currentPerSession(filePath).values()) {
		best = betterCandidate(best, candidate);
	}
	return best?.record ?? null;
}

/**
 * Newest record whose content differs from the displayed source — the next
 * actionable draft. A record matching the current source is not offered,
 * but it must not hide an older divergent one either.
 */
export function findActionableRecovery(
	filePath: string,
	currentSource: string,
): RecoveryRecord | null {
	let best: { record: RecoveryRecord; durable: boolean } | null = null;
	for (const candidate of currentPerSession(filePath).values()) {
		if (candidate.record.source === currentSource) continue;
		best = betterCandidate(best, candidate);
	}
	return best?.record ?? null;
}

/**
 * Retire recovery state for content that just reached disk, per session:
 * when the session's current version matches, every backend replica
 * retires with it instead of resurfacing later. A session whose current
 * draft diverges keeps that draft (only already-persisted replicas go);
 * other sessions are untouched.
 */
export function clearRecoveryForText(filePath: string, diskText: string): void {
	const bySession = new Map<string, BackendCandidate[]>();
	for (const candidate of collectCandidates(filePath)) {
		const list = bySession.get(candidate.record.sessionId) ?? [];
		list.push(candidate);
		bySession.set(candidate.record.sessionId, list);
	}
	for (const replicas of bySession.values()) {
		const winner = currentOfSession(replicas);
		if (!winner) continue;
		if (winner.record.source === diskText) {
			for (const replica of replicas) replica.remove();
		} else {
			for (const replica of replicas) {
				if (replica.record.source === diskText) replica.remove();
			}
		}
	}
}

export interface DiscardTarget {
	sessionId: string;
	rev: string;
	source: string;
}

/**
 * Discard exactly the reviewed record version. The session's current
 * version is reconciled across both backends first: an older replica in
 * one backend must not veto discarding the exact latest version the user
 * reviewed, while a newer version anywhere still refuses a stale discard.
 * Discarding the current version retires its superseded replicas too.
 */
export function discardRecoveryRecord(
	filePath: string,
	expected: DiscardTarget,
): { removed: boolean } {
	const matches = (record: RecoveryRecord): boolean =>
		record.filePath === filePath &&
		record.sessionId === expected.sessionId &&
		record.rev === expected.rev &&
		record.source === expected.source;
	const replicas = collectCandidates(filePath).filter(
		(candidate) => candidate.record.sessionId === expected.sessionId,
	);
	if (replicas.length === 0) {
		// No versioned record: drop a legacy twin holding the same content.
		const store = storage();
		if (store) {
			try {
				if (readLegacyRecord(store, filePath)?.source === expected.source) {
					for (const key of legacyKeys(filePath)) store.removeItem(key);
				}
			} catch {
				// Ignore storage failures on cleanup.
			}
		}
		return { removed: true };
	}
	const current = currentOfSession(replicas);
	if (!current || !matches(current.record)) return { removed: false };
	for (const replica of replicas) replica.remove();
	const store = storage();
	if (store) {
		try {
			if (readLegacyRecord(store, filePath)?.source === expected.source) {
				for (const key of legacyKeys(filePath)) store.removeItem(key);
			}
		} catch {
			// Ignore storage failures on cleanup.
		}
	}
	return { removed: true };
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
			for (const key of legacyKeys(filePath)) store.removeItem(key);
		} catch {
			// Ignore storage failures on cleanup.
		}
	}
	for (const key of memoryKeysForFile(filePath)) memoryFallback.delete(key);
}

/**
 * Re-key every recovery record of a renamed file to its new path, so a
 * draft saved before the rename is still offered when the file is opened
 * under its new name. A record leaves the old path only after its new copy
 * is stored with the same durability; otherwise the old copy is kept.
 */
export function moveRecoveryCopies(oldPath: string, newPath: string): void {
	if (oldPath === newPath) return;
	const current = currentPerSession(oldPath);
	if (current.size === 0) return;
	const store = storage();
	const replicas = collectCandidates(oldPath);
	for (const [sessionId, winner] of current) {
		const record: RecoveryRecord = { ...winner.record, filePath: newPath };
		const key = recoveryKey(newPath, sessionId);
		let stored = false;
		if (winner.durable && store) {
			try {
				const existing = readStoredRecord(store, key, newPath);
				if (!existing || existing.seq <= record.seq) store.setItem(key, JSON.stringify(record));
				stored = true;
			} catch {
				stored = false;
			}
		} else if (!winner.durable) {
			const existing = memoryFallback.get(key);
			if (!existing || existing.seq <= record.seq) memoryFallback.set(key, record);
			stored = true;
		}
		if (!stored) continue;
		for (const replica of replicas) {
			if (replica.record.sessionId === sessionId) replica.remove();
		}
	}
	// Legacy-format records were already migrated into per-session keys by
	// collectCandidates (which removes the legacy key only after the
	// replacement is stored), so they moved with the loop above.
}
