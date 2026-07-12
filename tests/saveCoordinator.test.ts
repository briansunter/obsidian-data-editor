import { describe, expect, test } from "bun:test";
import { createSaveCoordinator } from "../src/app/saveCoordinator";

interface Deferred<T> {
	promise: Promise<T>;
	resolve: (value: T | PromiseLike<T>) => void;
	reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
	let resolve!: Deferred<T>["resolve"];
	let reject!: Deferred<T>["reject"];
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

describe("SaveCoordinator", () => {
	test("persists writes in request order without overlap", async () => {
		const first = deferred<void>();
		const second = deferred<void>();
		const started: string[] = [];
		let activeWrites = 0;
		let maxActiveWrites = 0;
		const completions = [first, second];

		const coordinator = createSaveCoordinator(async (text) => {
			started.push(text);
			activeWrites += 1;
			maxActiveWrites = Math.max(maxActiveWrites, activeWrites);
			const completion = completions[started.length - 1];
			if (!completion) throw new Error("Unexpected write");
			await completion.promise;
			activeWrites -= 1;
		});

		const saveA = coordinator.save("A");
		const saveB = coordinator.save("B");
		await Promise.resolve();

		expect(started).toEqual(["A"]);
		expect(maxActiveWrites).toBe(1);

		first.resolve();
		await saveA;
		await Promise.resolve();
		expect(started).toEqual(["A", "B"]);

		second.resolve();
		await saveB;
		expect(maxActiveWrites).toBe(1);
	});

	test("continues with newer snapshots after a failed write", async () => {
		const started: string[] = [];
		const coordinator = createSaveCoordinator(async (text) => {
			started.push(text);
			if (text === "A") throw new Error("disk full");
		});

		const failed = coordinator.save("A");
		const recovered = coordinator.save("B");

		const failure = await failed.then(
			() => null,
			(error: unknown) => error,
		);
		expect(failure).toBeInstanceOf(Error);
		expect((failure as Error).message).toBe("disk full");
		await recovered;
		expect(started).toEqual(["A", "B"]);
	});

	test("drain waits for an in-flight request", async () => {
		const pending = deferred<void>();
		let drained = false;
		const coordinator = createSaveCoordinator(async () => pending.promise);
		const save = coordinator.save("A");
		const drain = coordinator.drain().then(() => { drained = true; });
		await Promise.resolve();
		expect(drained).toBe(false);

		pending.resolve();
		await save;
		await drain;
		expect(drained).toBe(true);
	});
});
