export interface SaveCoordinator {
	/** Resolve after this exact snapshot has been persisted. */
	save(text: string): Promise<void>;
	/** Resolve when every queued request has settled. */
	drain(): Promise<void>;
}

/**
 * Keep persistence ordered even when a write is slower than the debounce
 * interval. A failed write rejects its own request but does not poison later
 * saves in the queue.
 */
export function createSaveCoordinator(write: (text: string) => Promise<void>): SaveCoordinator {
	let tail: Promise<void> = Promise.resolve();

	return {
		save(text: string): Promise<void> {
			const request = tail.then(() => write(text));
			tail = request.catch(() => undefined);
			return request;
		},
		drain(): Promise<void> {
			return tail;
		},
	};
}
