import { afterEach, describe, expect, test } from "bun:test";
import {
	clearAllRecoveryCopies,
	findActionableRecovery,
	moveRecoveryCopies,
	readRecoveryCopy,
	setRecoveryVaultScope,
	writeRecoveryCopy,
} from "../src/app/recoveryStore";
import { makeFakeStorage, useStorage } from "./helpers/fakeStorage";

afterEach(() => {
	setRecoveryVaultScope(null);
	for (const path of ["old.json", "new.json", "dir/old.yaml", "moved/old.yaml"]) clearAllRecoveryCopies(path);
	useStorage(undefined);
});

describe("recovery copies follow a renamed file", () => {
	test("a durable draft moves to the new path and leaves the old one", () => {
		const fake = makeFakeStorage();
		useStorage(fake);
		writeRecoveryCopy("old.json", '{"draft":1}', "close-time save failed", "s1");
		moveRecoveryCopies("old.json", "new.json");
		expect(readRecoveryCopy("old.json")).toBeNull();
		const moved = readRecoveryCopy("new.json");
		expect(moved?.source).toBe('{"draft":1}');
		expect(moved?.filePath).toBe("new.json");
		expect(moved?.sessionId).toBe("s1");
		expect(findActionableRecovery("new.json", "{}")?.source).toBe('{"draft":1}');
		expect([...fake.data.keys()].some((key) => key.includes("old.json"))).toBe(false);
	});

	test("every session's draft moves, inside a vault scope and across folders", () => {
		useStorage(makeFakeStorage());
		setRecoveryVaultScope("Vault A");
		writeRecoveryCopy("dir/old.yaml", "a: 1\n", "r", "s1");
		writeRecoveryCopy("dir/old.yaml", "a: 2\n", "r", "s2");
		moveRecoveryCopies("dir/old.yaml", "moved/old.yaml");
		expect(readRecoveryCopy("dir/old.yaml")).toBeNull();
		expect(findActionableRecovery("moved/old.yaml", "a: 2\n")?.source).toBe("a: 1\n");
		expect(readRecoveryCopy("moved/old.yaml")?.source).toBe("a: 2\n");
	});

	test("the old copy is kept when the new copy cannot be stored durably", () => {
		const fake = makeFakeStorage();
		useStorage(fake);
		writeRecoveryCopy("old.json", "{}", "r", "s1");
		fake.failWrites = true;
		moveRecoveryCopies("old.json", "new.json");
		expect(readRecoveryCopy("old.json")?.source).toBe("{}");
	});

	test("a volatile (memory) draft moves too", () => {
		const fake = makeFakeStorage();
		fake.failWrites = true;
		useStorage(fake);
		const write = writeRecoveryCopy("old.json", "[1]", "r", "s1");
		expect(write.durable).toBe(false);
		moveRecoveryCopies("old.json", "new.json");
		expect(readRecoveryCopy("old.json")).toBeNull();
		expect(readRecoveryCopy("new.json")?.source).toBe("[1]");
	});

	test("renaming a file without drafts is a no-op", () => {
		const fake = makeFakeStorage();
		useStorage(fake);
		moveRecoveryCopies("old.json", "new.json");
		expect(fake.data.size).toBe(0);
	});
});
