import { describe, expect, test } from "bun:test";
import {
	createDebouncedSaveScheduler,
	type SaveTimerApi,
} from "../src/app/debouncedSave";

function fakeTimers() {
	let nextId = 0;
	const callbacks = new Map<number, () => void>();
	const delays: number[] = [];
	const api: SaveTimerApi = {
		set(callback, delayMs) {
			nextId += 1;
			callbacks.set(nextId, callback);
			delays.push(delayMs);
			return nextId;
		},
		clear(handle) {
			callbacks.delete(handle as number);
		},
	};
	return {
		api,
		delays,
		pendingCount: () => callbacks.size,
		fireAll() {
			const pending = [...callbacks.values()];
			callbacks.clear();
			for (const callback of pending) callback();
		},
	};
}

async function drainPromises(): Promise<void> {
	await Promise.resolve();
	await Promise.resolve();
}

describe("debounced save scheduler", () => {
	test("coalesces snapshots and uses the newest delay", async () => {
		const timers = fakeTimers();
		const saved: string[] = [];
		const scheduler = createDebouncedSaveScheduler(
			async (text) => { saved.push(text); },
			() => undefined,
			timers.api,
		);

		scheduler.schedule("first", 100);
		scheduler.schedule("latest", 250);

		expect(timers.delays).toEqual([100, 250]);
		expect(timers.pendingCount()).toBe(1);
		timers.fireAll();
		await drainPromises();
		expect(saved).toEqual(["latest"]);
	});

	test("cancel prevents a pending snapshot from being written", async () => {
		const timers = fakeTimers();
		const saved: string[] = [];
		const scheduler = createDebouncedSaveScheduler(
			async (text) => { saved.push(text); },
			() => undefined,
			timers.api,
		);

		scheduler.schedule("discard", 100);
		scheduler.cancel();
		timers.fireAll();
		await drainPromises();

		expect(timers.pendingCount()).toBe(0);
		expect(saved).toEqual([]);
	});

	test("flush persists a pending snapshot immediately and exactly once", async () => {
		const timers = fakeTimers();
		const saved: string[] = [];
		const scheduler = createDebouncedSaveScheduler(
			async (text) => { saved.push(text); },
			() => undefined,
			timers.api,
		);

		scheduler.schedule("before navigation", 10_000);
		await scheduler.flush();
		timers.fireAll();
		await drainPromises();

		expect(timers.pendingCount()).toBe(0);
		expect(saved).toEqual(["before navigation"]);
	});

	test("reports write failures and remains reusable", async () => {
		const timers = fakeTimers();
		const saved: string[] = [];
		const errors: unknown[] = [];
		const scheduler = createDebouncedSaveScheduler(
			async (text) => {
				if (text === "bad") throw new Error("disk full");
				saved.push(text);
			},
			(error) => errors.push(error),
			timers.api,
		);

		scheduler.schedule("bad", 1);
		timers.fireAll();
		await drainPromises();
		scheduler.schedule("good", 1);
		timers.fireAll();
		await drainPromises();

		expect(errors).toHaveLength(1);
		expect(errors[0]).toBeInstanceOf(Error);
		expect(saved).toEqual(["good"]);
	});

	test("flush reports and rejects a failed write so unload callers can react", async () => {
		const timers = fakeTimers();
		const errors: unknown[] = [];
		const scheduler = createDebouncedSaveScheduler(
			async () => { throw new Error("conflict"); },
			(error) => errors.push(error),
			timers.api,
		);

		scheduler.schedule("local edit", 100);

		let thrown: unknown;
		try {
			await scheduler.flush();
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(Error);
		expect((thrown as Error).message).toContain("conflict");
		expect(errors).toHaveLength(1);
		expect(timers.pendingCount()).toBe(0);
	});
});
