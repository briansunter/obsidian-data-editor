/** Durable recovery copies for dirty drafts that cannot be persisted normally. */

export interface RecoveryRecord {
	filePath: string;
	source: string;
	savedAt: number;
	reason: string;
}

function recoveryKey(filePath: string): string {
	return `obsidian-data-editor:recovery:${filePath}`;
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

export function writeRecoveryCopy(filePath: string, source: string, reason: string): string {
	const record: RecoveryRecord = { filePath, source, savedAt: Date.now(), reason };
	const store = storage();
	if (store) {
		try {
			store.setItem(recoveryKey(filePath), JSON.stringify(record));
			return recoveryKey(filePath);
		} catch {
			// Fall through to memory fallback.
		}
	}
	memoryFallback.set(filePath, record);
	return `memory:${filePath}`;
}

export function readRecoveryCopy(filePath: string): RecoveryRecord | null {
	const store = storage();
	if (store) {
		try {
			const raw = store.getItem(recoveryKey(filePath));
			if (raw) return JSON.parse(raw) as RecoveryRecord;
		} catch {
			// Fall through to memory fallback.
		}
	}
	return memoryFallback.get(filePath) ?? null;
}

export function clearRecoveryCopy(filePath: string): void {
	const store = storage();
	if (store) {
		try {
			store.removeItem(recoveryKey(filePath));
		} catch {
			// Ignore storage failures on cleanup.
		}
	}
	memoryFallback.delete(filePath);
}
