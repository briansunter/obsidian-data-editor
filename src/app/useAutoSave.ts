import { useCallback, useEffect, useRef } from "react";
import {
	createDebouncedSaveScheduler,
	type DebouncedSaveScheduler,
} from "./debouncedSave";
import { createSaveCoordinator, type SaveCoordinator } from "./saveCoordinator";

interface AutoSaveOptions {
	enabled: boolean;
	delayMs: number;
	onSave: (text: string) => Promise<void>;
	onError?: (error: unknown) => void;
}

export interface AutoSaveHandle {
	scheduleSave: (text: string) => void;
	saveNow: (text: string) => Promise<void>;
	cancel: () => void;
	flush: () => Promise<void>;
}

export function useAutoSave({ enabled, delayMs, onSave, onError }: AutoSaveOptions): AutoSaveHandle {
	const onSaveRef = useRef(onSave);
	onSaveRef.current = onSave;
	const onErrorRef = useRef(onError);
	onErrorRef.current = onError;
	const coordinatorRef = useRef<SaveCoordinator | null>(null);
	if (coordinatorRef.current === null) {
		coordinatorRef.current = createSaveCoordinator((text) => onSaveRef.current(text));
	}

	const reportError = useCallback((error: unknown) => {
		onErrorRef.current?.(error);
		console.error("Data Editor save failed", error);
	}, []);
	const schedulerRef = useRef<DebouncedSaveScheduler | null>(null);
	if (schedulerRef.current === null) {
		schedulerRef.current = createDebouncedSaveScheduler(
			(text) => coordinatorRef.current?.save(text) ?? Promise.resolve(),
			reportError,
		);
	}

	const cancel = useCallback(() => {
		schedulerRef.current?.cancel();
	}, []);

	const flushPending = useCallback(async () => {
		await schedulerRef.current?.flush();
		await coordinatorRef.current?.drain();
	}, []);

	const saveNow = useCallback(async (text: string) => {
		cancel();
		try {
			await coordinatorRef.current?.save(text);
		} catch (error) {
			reportError(error);
			// Rethrow so close preparation can route the failed draft to
			// recovery instead of treating it as persisted.
			throw error;
		}
	}, [cancel, reportError]);

	const scheduleSave = useCallback(
		(text: string) => {
			if (!enabled) return;
			schedulerRef.current?.schedule(text, delayMs);
		},
		[delayMs, enabled],
	);

	const previousConfig = useRef({ delayMs, enabled });
	// Preserve a snapshot scheduled under the previous settings. Changing the
	// delay or disabling autosave must not silently discard an accepted edit.
	useEffect(() => {
		const previous = previousConfig.current;
		previousConfig.current = { delayMs, enabled };
		if (previous.delayMs !== delayMs || previous.enabled !== enabled) {
			void flushPending().catch(() => undefined);
		}
	}, [delayMs, enabled, flushPending]);
	useEffect(() => () => {
		void flushPending().catch(() => undefined);
	}, [flushPending]);

	return { scheduleSave, saveNow, cancel, flush: flushPending };
}
