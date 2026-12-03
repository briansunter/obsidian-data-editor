/**
 * Controllable stand-in for persistent storage. Methods always consult the
 * same object, so tests flip storage health via `failWrites` without
 * swapping the backing map.
 */
export interface FakeStorage extends Storage {
	data: Map<string, string>;
	failWrites: boolean;
}

export function makeFakeStorage(): FakeStorage {
	const data = new Map<string, string>();
	const storage = {
		data,
		failWrites: false,
		get length() {
			return data.size;
		},
		key: (index: number) => [...data.keys()][index] ?? null,
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => {
			if (storage.failWrites) throw new Error("storage denied");
			data.set(key, value);
		},
		removeItem: (key: string) => {
			data.delete(key);
		},
		clear: () => data.clear(),
	};
	return storage;
}

export function useStorage(storage: FakeStorage | undefined): void {
	if (typeof window === "undefined") Object.defineProperty(globalThis, "window", { value: globalThis, configurable: true, writable: true });
	const scope = window as unknown as Record<string, unknown>;
	if (storage === undefined) delete scope.localStorage;
	else scope.localStorage = storage;
}
