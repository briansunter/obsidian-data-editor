export interface SaveTimerApi {
	set(callback: () => void, delayMs: number): unknown;
	clear(handle: unknown): void;
}

export interface DebouncedSaveScheduler {
	schedule(text: string, delayMs: number): void;
	cancel(): void;
	flush(): Promise<void>;
}

const DEFAULT_TIMERS: SaveTimerApi = {
	set(callback, delayMs) {
		return setTimeout(callback, delayMs);
	},
	clear(handle) {
		clearTimeout(handle as ReturnType<typeof setTimeout>);
	},
};

/**
 * Own the pending-snapshot lifecycle independently from React. Persistence
 * ordering remains the SaveCoordinator's responsibility; this module only
 * coalesces, cancels, or flushes the latest validated snapshot.
 */
export function createDebouncedSaveScheduler(
	save: (text: string) => Promise<void>,
	reportError: (error: unknown) => void,
	timers: SaveTimerApi = DEFAULT_TIMERS,
): DebouncedSaveScheduler {
	let timerHandle: unknown;
	let timerScheduled = false;
	let pendingText: string | null = null;

	const clearTimer = (): void => {
		if (!timerScheduled) return;
		timers.clear(timerHandle);
		timerScheduled = false;
	};

	const takePending = (): string | null => {
		const text = pendingText;
		pendingText = null;
		return text;
	};

	const persist = async (text: string, rethrow: boolean): Promise<void> => {
		try {
			await save(text);
		} catch (error) {
			reportError(error);
			if (rethrow) throw error;
		}
	};

	return {
		schedule(text, delayMs) {
			clearTimer();
			pendingText = text;
			timerHandle = timers.set(() => {
				timerScheduled = false;
				const pending = takePending();
				if (pending !== null) void persist(pending, false);
			}, delayMs);
			timerScheduled = true;
		},
		cancel() {
			clearTimer();
			pendingText = null;
		},
		async flush() {
			clearTimer();
			const pending = takePending();
			if (pending !== null) await persist(pending, true);
		},
	};
}
