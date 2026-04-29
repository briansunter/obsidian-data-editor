import { useCallback, useEffect, useRef } from "react";

interface AutoSaveOptions {
	enabled: boolean;
	delayMs: number;
	onSave: (text: string) => Promise<void>;
}

export interface AutoSaveHandle {
	scheduleSave: (text: string) => void;
	saveNow: (text: string) => Promise<void>;
	cancel: () => void;
}

export function useAutoSave({ enabled, delayMs, onSave }: AutoSaveOptions): AutoSaveHandle {
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const onSaveRef = useRef(onSave);
	onSaveRef.current = onSave;

	const cancel = useCallback(() => {
		if (timer.current !== null) {
			clearTimeout(timer.current);
			timer.current = null;
		}
	}, []);

	const saveNow = useCallback(async (text: string) => {
		cancel();
		try {
			await onSaveRef.current(text);
		} catch (error) {
			console.error("Data Editor save failed", error);
		}
	}, [cancel]);

	const scheduleSave = useCallback(
		(text: string) => {
			if (!enabled) return;
			cancel();
			timer.current = setTimeout(() => {
				timer.current = null;
				void onSaveRef.current(text).catch((error) => {
					console.error("Data Editor save failed", error);
				});
			}, delayMs);
		},
		[cancel, delayMs, enabled],
	);

	useEffect(() => cancel, [cancel]);

	return { scheduleSave, saveNow, cancel };
}
