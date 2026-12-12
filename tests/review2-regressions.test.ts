import { afterEach, describe, expect, test } from "bun:test";
import {
	clearAllRecoveryCopies,
	clearRecoveryForText,
	discardRecoveryRecord,
	findActionableRecovery,
	readRecoveryCopy,
	writeRecoveryCopy,
} from "../src/app/recoveryStore";
import { nextSavedBaseline, prepareSessionUnload } from "../src/app/sessionClose";
import { jsonAdapter } from "../src/adapters/jsonAdapter";
import { yamlAdapter } from "../src/adapters/yamlAdapter";
import { convertScalarPreserving } from "../src/model/operations";
import { parseLosslessNumber } from "../src/model/numericFidelity";
import { computeVisibleWindow, resolveRevealAnchor } from "../src/app/treeState";
import { makeFakeStorage, useStorage, type FakeStorage } from "./helpers/fakeStorage";
import type { TreeNode } from "../src/model/tree";

// --- Controllable persistent storage (shared helper) -------------------------

const globalScope = globalThis as Record<string, unknown>;
const originalLocalStorage = globalScope.localStorage;

afterEach(() => {
	globalScope.localStorage = originalLocalStorage;
});

let fileSeq = 0;
function freshFile(): string {
	fileSeq += 1;
	return `review2-${fileSeq}-${Date.now()}.json`;
}

// --- P1: save acknowledgment reflects what reached disk --------------------

describe("save acknowledgment baseline", () => {
	test("delayed save completing after an undo marks the editor dirty, not clean", () => {
		// Open A; edit to B; slow manual save of B starts; undo back to A
		// before it ends; save B completes. Disk holds B, editor holds A.
		let savedBaseline = "A";
		savedBaseline = nextSavedBaseline(savedBaseline, "B");
		expect(savedBaseline).toBe("B");
		const editorText = "A";
		expect(editorText !== savedBaseline).toBe(true); // still dirty
	});

	test("close after that sequence persists the reverted draft", async () => {
		const file = freshFile();
		const fake = makeFakeStorage();
		useStorage(fake);
		try {
			let disk = "B";
			let acknowledged = "B";
			const result = await prepareSessionUnload({
				filePath: file,
				sessionId: "s1",
				canPersistSource: () => true,
				getRevision: () => 7,
				getCurrentSource: () => "A",
				getSavedSource: () => acknowledged,
				flush: () => Promise.resolve(),
				saveNow: (text) => {
					disk = text;
					// Mirror the App's onSave acknowledgment: the baseline
					// becomes whatever actually reached disk.
					acknowledged = nextSavedBaseline(acknowledged, text);
					return Promise.resolve();
				},
			});
			expect(result.kind).toBe("saved");
			expect(disk).toBe("A");
		} finally {
			clearAllRecoveryCopies(file);
		}
	});
});

// --- P1: close-time flush failure still recovers ----------------------------

describe("close-time flush failure", () => {
	test("rejected flush writes a recovery copy instead of bypassing it", async () => {
		const file = freshFile();
		const fake = makeFakeStorage();
		useStorage(fake);
		try {
			let saveCalls = 0;
			const result = await prepareSessionUnload({
				filePath: file,
				sessionId: "s1",
				canPersistSource: () => true,
				getRevision: () => 1,
				getCurrentSource: () => '{"dirty":true}',
				getSavedSource: () => "{}",
				flush: () => Promise.reject(new Error("flush boom")),
				saveNow: () => {
					saveCalls += 1;
					return Promise.resolve();
				},
			});
			expect(result.kind).toBe("recovered");
			expect(saveCalls).toBe(0);
			expect(readRecoveryCopy(file)?.source).toBe('{"dirty":true}');
		} finally {
			clearAllRecoveryCopies(file);
		}
	});

	test("flush failure with denied storage reports blocked, not recovered", async () => {
		const file = freshFile();
		useStorage(undefined); // no persistent storage anywhere
		try {
			const result = await prepareSessionUnload({
				filePath: file,
				sessionId: "s1",
				canPersistSource: () => true,
				getRevision: () => 1,
				getCurrentSource: () => '{"dirty":true}',
				getSavedSource: () => "{}",
				flush: () => Promise.reject(new Error("flush boom")),
				saveNow: () => Promise.resolve(),
			});
			// Volatile-only retention must not authorize teardown as success.
			expect(result.kind).toBe("blocked");
		} finally {
			clearAllRecoveryCopies(file);
		}
	});

	test("prepareSessionUnload never throws, even when everything fails", async () => {
		const file = freshFile();
		useStorage(undefined);
		try {
			const result = await prepareSessionUnload({
				filePath: file,
				sessionId: "s1",
				canPersistSource: () => false,
				getRevision: () => 1,
				getCurrentSource: () => "{invalid",
				getSavedSource: () => "{}",
				flush: () => Promise.reject(new Error("nope")),
				saveNow: () => Promise.reject(new Error("nope")),
			});
			expect(result.kind).toBe("blocked");
		} finally {
			clearAllRecoveryCopies(file);
		}
	});
});

// --- P1: recovery lifecycle --------------------------------------------------

describe("recovery record lifecycle", () => {
	test("clean close with an unresolved banner keeps the recovery draft", async () => {
		const file = freshFile();
		const fake = makeFakeStorage();
		useStorage(fake);
		try {
			writeRecoveryCopy(file, '{"recovered":true}', "earlier failure", "old-session");
			// Reopen: disk version D displayed, banner offers R. Close the
			// file without choosing Restore or Discard; D is clean.
			const result = await prepareSessionUnload({
				filePath: file,
				sessionId: "new-session",
				canPersistSource: () => true,
				getRevision: () => 2,
				getCurrentSource: () => '{"disk":true}',
				getSavedSource: () => '{"disk":true}',
				flush: () => Promise.resolve(),
				saveNow: () => Promise.resolve(),
			});
			expect(result.kind).toBe("saved");
			expect(readRecoveryCopy(file)?.source).toBe('{"recovered":true}');
		} finally {
			clearAllRecoveryCopies(file);
		}
	});

	test("persisting the recovered content clears only that record", async () => {
		const file = freshFile();
		const fake = makeFakeStorage();
		useStorage(fake);
		try {
			expect(readRecoveryCopy(file)).toBeNull();
			clearRecoveryForText(file, '{"unrelated":1}');
			writeRecoveryCopy(file, '{"recovered":true}', "failure", "s1");
			clearRecoveryForText(file, '{"unrelated":1}');
			expect(readRecoveryCopy(file)?.source).toBe('{"recovered":true}');
			clearRecoveryForText(file, '{"recovered":true}');
			expect(readRecoveryCopy(file)).toBeNull();
		} finally {
			clearAllRecoveryCopies(file);
		}
	});
});

// --- P1: recovery store durability and isolation -----------------------------

describe("recovery store durability", () => {
	test("denied storage reports volatile, never durable", () => {
		const file = freshFile();
		const fake = makeFakeStorage();
		fake.failWrites = true;
		useStorage(fake);
		try {
			const res = writeRecoveryCopy(file, "draft", "reason", "s1");
			expect(res.durable).toBe(false);
			// Volatile copy is still readable while the process lives.
			expect(readRecoveryCopy(file)?.source).toBe("draft");
		} finally {
			clearAllRecoveryCopies(file);
		}
	});

	test("a newer fallback copy shadows a stale persistent record", () => {
		const file = freshFile();
		const fake = makeFakeStorage();
		useStorage(fake);
		try {
			fake.data.set(
				`obsidian-data-editor:recovery:${file}:old`,
				JSON.stringify({
					filePath: file,
					sessionId: "old",
					source: "stale",
					savedAt: 1,
					reason: "old",
				}),
			);
			// Assert the fixture actually exposes the stale record before
			// exercising the code under test.
			expect(fake.length).toBe(1);
			expect(fake.getItem(`obsidian-data-editor:recovery:${file}:old`)).not.toBeNull();
			expect(readRecoveryCopy(file)?.source).toBe("stale");
			// Storage now denies writes on the SAME object, so the backing
			// map is shared and the newer draft lands in memory.
			fake.failWrites = true;
			const res = writeRecoveryCopy(file, "fresh", "reason", "new");
			expect(res.durable).toBe(false);
			expect(readRecoveryCopy(file)?.source).toBe("fresh");
		} finally {
			fake.failWrites = false;
			clearAllRecoveryCopies(file);
		}
	});

	test("two panes keep isolated drafts; ack of one keeps the other", () => {
		const file = freshFile();
		const fake = makeFakeStorage();
		useStorage(fake);
		try {
			writeRecoveryCopy(file, "pane-A-draft", "A failed", "pane-A");
			writeRecoveryCopy(file, "pane-B-draft", "B failed", "pane-B");
			const latest = readRecoveryCopy(file);
			expect(latest).not.toBeNull();
			expect(["pane-A-draft", "pane-B-draft"]).toContain(latest?.source ?? "");
			// Pane A persists its draft: only A's record is obsolete.
			clearRecoveryForText(file, "pane-A-draft");
			expect(readRecoveryCopy(file)?.source).toBe("pane-B-draft");
		} finally {
			clearAllRecoveryCopies(file);
		}
	});
});

// --- P1: numeric fidelity across parsing, conversion, input ------------------

describe("numeric fidelity policy", () => {
	test("nonzero subnormal literals stay tree-editable and are never rewritten", () => {
		for (const literal of ["3e-324", "9e-324"]) {
			const doc = jsonAdapter.parse(`{"value":${literal},"other":0}`).document;
			expect(doc?.treeSupported ?? true).not.toBe(false);
			const r = jsonAdapter.applyOperation(doc!, {
				type: "set-value",
				path: { format: "json", segments: [{ type: "key", key: "other" }] },
				value: 1,
			});
			expect(jsonAdapter.serialize(r.document, { jsonIndent: 2, jsonTrailingNewline: false }).text).toBe(
				`{"value":${literal},"other":1}`,
			);
		}
	});

	test("ordinary and formatting-only literals stay tree-editable", () => {
		expect(jsonAdapter.parse('{"v":0.1}').document?.treeSupported ?? true).not.toBe(false);
		expect(jsonAdapter.parse('{"v":1e3}').document?.treeSupported ?? true).not.toBe(false);
		expect(jsonAdapter.parse('{"v":5e-324}').document?.treeSupported ?? true).not.toBe(false);
		expect(jsonAdapter.parse('{"v":42}').document?.treeSupported ?? true).not.toBe(false);
	});

	test("yaml subnormal rounding is source-only, ordinary decimals are not", () => {
		expect(yamlAdapter.parse("v: 3e-324\n").document?.treeSupported).toBe(false);
		expect(yamlAdapter.parse("v: 0.1\n").document?.treeSupported ?? true).not.toBe(false);
	});

	test("unsafe numeric strings are refused by conversion, not rounded", () => {
		expect(() => convertScalarPreserving("9007199254740993", "number")).toThrow();
		expect(() => convertScalarPreserving("3e-324", "number")).toThrow();
		expect(() => convertScalarPreserving("1e-400", "number")).toThrow();
		expect(() => parseLosslessNumber("9007199254740993")).toThrow();
		expect(parseLosslessNumber("42")).toBe(42);
		expect(parseLosslessNumber("0.1")).toBe(0.1);
	});
});

// --- P2: render window keeps distant matches reachable -----------------------

function syntheticRows(count: number): TreeNode[] {
	const rows: TreeNode[] = [];
	for (let i = 0; i < count; i++) {
		rows.push({
			id: `r${i}`,
			path: { format: "json", segments: [{ type: "index", index: i }] },
			parentId: "$",
			depth: 1,
			kind: "scalar",
			key: null,
			index: i,
			valueType: "number",
			valuePreview: String(i),
			childCount: 0,
			expandable: false,
		});
	}
	return rows;
}

describe("movable render window", () => {
	test("a match beyond row 2000 is rendered when it is the anchor", () => {
		const rows = syntheticRows(3000);
		const windowed = computeVisibleWindow(rows, "r2500");
		expect(windowed.visible.some((row) => row.id === "r2500")).toBe(true);
		expect(windowed.visible.length).toBeLessThanOrEqual(2000);
	});

	test("without an anchor the window starts at the top", () => {
		const rows = syntheticRows(3000);
		const windowed = computeVisibleWindow(rows, null);
		expect(windowed.start).toBe(0);
		expect(windowed.visible).toHaveLength(2000);
	});

	test("small trees render fully", () => {
		const rows = syntheticRows(10);
		const windowed = computeVisibleWindow(rows, "r9");
		expect(windowed.visible).toHaveLength(10);
	});
});

// --- P1: validity is evaluated against the exact persisted candidate --------

describe("close validity snapshot", () => {
	test("valid-to-invalid edit during a delayed flush is recovered, never written", async () => {
		const file = freshFile();
		const fake = makeFakeStorage();
		useStorage(fake);
		let disk = '{"valid":true}';
		let current = '{"valid":true}';
		let releaseFlush!: () => void;
		const flushGate = new Promise<void>((resolve) => {
			releaseFlush = resolve;
		});
		try {
			const pending = prepareSessionUnload({
				filePath: file,
				sessionId: "s1",
				canPersistSource: (candidate) => {
					try {
						JSON.parse(candidate);
						return true;
					} catch {
						return false;
					}
				},
				getRevision: () => 1,
				getCurrentSource: () => current,
				getSavedSource: () => disk,
				flush: () => flushGate,
				saveNow: (text) => {
					disk = text;
					return Promise.resolve();
				},
			});
			// The draft turns invalid while the flush is still pending.
			current = "{invalid";
			releaseFlush();
			const result = await pending;
			expect(disk).toBe('{"valid":true}');
			expect(result.kind).toBe("recovered");
			expect(readRecoveryCopy(file)?.source).toBe("{invalid");
		} finally {
			clearAllRecoveryCopies(file);
		}
	});
});

// --- P1: legacy recovery migration -------------------------------------------

describe("legacy recovery migration", () => {
	function seedLegacy(file: string, source: string): void {
		const fake = globalScope.localStorage as FakeStorage;
		fake.data.set(
			`obsidian-data-editor:recovery:${file}`,
			JSON.stringify({ filePath: file, source, savedAt: 5, reason: "old" }),
		);
	}

	test("previous-format draft remains discoverable after upgrade", () => {
		const file = freshFile();
		const fake = makeFakeStorage();
		useStorage(fake);
		try {
			seedLegacy(file, "legacy-draft");
			const found = readRecoveryCopy(file);
			expect(found?.source).toBe("legacy-draft");
			expect(typeof found?.sessionId).toBe("string");
			// Successful migration replaces the legacy key with a durable
			// versioned record.
			expect(fake.getItem(`obsidian-data-editor:recovery:${file}`)).toBeNull();
			expect(readRecoveryCopy(file)?.source).toBe("legacy-draft");
		} finally {
			clearAllRecoveryCopies(file);
		}
	});

	test("failed migration leaves the legacy copy available", () => {
		const file = freshFile();
		const fake = makeFakeStorage();
		useStorage(fake);
		try {
			seedLegacy(file, "legacy-draft");
			fake.failWrites = true;
			expect(readRecoveryCopy(file)?.source).toBe("legacy-draft");
			expect(fake.getItem(`obsidian-data-editor:recovery:${file}`)).not.toBeNull();
		} finally {
			fake.failWrites = false;
			clearAllRecoveryCopies(file);
		}
	});
});

// --- P1: discarding one displayed record keeps the others --------------------

describe("per-record discard", () => {
	test("discarding the displayed draft preserves an unseen one", () => {
		const file = freshFile();
		const fake = makeFakeStorage();
		useStorage(fake);
		try {
			writeRecoveryCopy(file, "pane-A-draft", "A failed", "pane-A");
			writeRecoveryCopy(file, "pane-B-draft", "B failed", "pane-B");
			const displayed = readRecoveryCopy(file);
			if (!displayed) throw new Error("no recovery displayed");
			const result = discardRecoveryRecord(file, {
				sessionId: displayed.sessionId,
				rev: displayed.rev,
				source: displayed.source,
			});
			expect(result.removed).toBe(true);
			const next = readRecoveryCopy(file);
			expect(next).not.toBeNull();
			expect(next?.source).not.toBe(displayed.source);
			expect(["pane-A-draft", "pane-B-draft"]).toContain(next?.source ?? "");
		} finally {
			clearAllRecoveryCopies(file);
		}
	});

	test("a stale banner cannot discard a newer version of the same record", () => {
		for (const withStorage of [true, false]) {
			const file = freshFile();
			const fake = makeFakeStorage();
			useStorage(withStorage ? fake : undefined);
			try {
				writeRecoveryCopy(file, "session-A-v1", "first failure", "session-A");
				const displayed = readRecoveryCopy(file);
				if (!displayed) throw new Error("no recovery displayed");
				// The same session recovers a newer draft under its key.
				writeRecoveryCopy(file, "session-A-v2", "second failure", "session-A");
				const staleAttempt = discardRecoveryRecord(file, {
					sessionId: displayed.sessionId,
					rev: displayed.rev,
					source: displayed.source,
				});
				expect(staleAttempt.removed).toBe(false);
				expect(readRecoveryCopy(file)?.source).toBe("session-A-v2");
			} finally {
				clearAllRecoveryCopies(file);
			}
		}
	});
});

// --- P2: reveal anchor follows the most recent navigation --------------------

describe("resolveRevealAnchor", () => {
	test("search traversal reveals the current match", () => {
		expect(resolveRevealAnchor("search", "sel", "match")).toBe("match");
		expect(resolveRevealAnchor("search", null, "match")).toBe("match");
	});

	test("keyboard or pointer selection takes control back", () => {
		expect(resolveRevealAnchor("select", "sel", "match")).toBe("sel");
		expect(resolveRevealAnchor("select", null, "match")).toBe("match");
		expect(resolveRevealAnchor("select", "sel", null)).toBe("sel");
	});
});

// --- P2: persistent updates win ties; fallbacks are superseded --------------

describe("recovery backend precedence", () => {
	test("a durable write wins a timestamp tie against its own fallback", () => {
		const file = freshFile();
		const fake = makeFakeStorage();
		useStorage(fake);
		const realNow = Date.now;
		try {
			Date.now = () => 9_999_999;
			fake.failWrites = true;
			const first = writeRecoveryCopy(file, "v1-volatile", "denied", "s1");
			expect(first.durable).toBe(false);
			fake.failWrites = false;
			const second = writeRecoveryCopy(file, "v2-durable", "ok", "s1");
			expect(second.durable).toBe(true);
			expect(readRecoveryCopy(file)?.source).toBe("v2-durable");
		} finally {
			Date.now = realNow;
			clearAllRecoveryCopies(file);
		}
	});

	test("records are validated against the requested file identity", () => {
		const fake = makeFakeStorage();
		useStorage(fake);
		try {
			writeRecoveryCopy("a.json:copy.json", "other-file-draft", "x", "s1");
			expect(readRecoveryCopy("a.json")).toBeNull();
			expect(readRecoveryCopy("a.json:copy.json")?.source).toBe("other-file-draft");
		} finally {
			clearAllRecoveryCopies("a.json:copy.json");
			clearAllRecoveryCopies("a.json");
		}
	});

	test("discovery skips the current source and offers older divergent drafts", () => {
		const file = freshFile();
		const fake = makeFakeStorage();
		useStorage(fake);
		try {
			writeRecoveryCopy(file, "older-divergent", "older", "s-old");
			writeRecoveryCopy(file, "matching-current", "newest", "s-new");
			expect(findActionableRecovery(file, "matching-current")?.source).toBe("older-divergent");
			expect(findActionableRecovery(file, "something-else")?.source).toBe("matching-current");
			expect(findActionableRecovery(file, "older-divergent")?.source).toBe("matching-current");
		} finally {
			clearAllRecoveryCopies(file);
		}
	});
});

// --- Mixed persistent/memory version reconciliation --------------------------

describe("mixed-backend version reconciliation", () => {
	test("discarding the displayed version retires its superseded replica", () => {
		const file = freshFile();
		const fake = makeFakeStorage();
		useStorage(fake);
		try {
			writeRecoveryCopy(file, "session-A-v1", "first", "session-A");
			fake.failWrites = true;
			writeRecoveryCopy(file, "session-A-v2", "second", "session-A");
			fake.failWrites = false;
			const displayed = readRecoveryCopy(file);
			if (!displayed) throw new Error("no recovery displayed");
			expect(displayed.source).toBe("session-A-v2");
			const result = discardRecoveryRecord(file, {
				sessionId: displayed.sessionId,
				rev: displayed.rev,
				source: displayed.source,
			});
			expect(result.removed).toBe(true);
			expect(readRecoveryCopy(file)).toBeNull();
		} finally {
			clearAllRecoveryCopies(file);
		}
	});

	test("superseded replicas are not offered as independent drafts", () => {
		const file = freshFile();
		const fake = makeFakeStorage();
		useStorage(fake);
		try {
			writeRecoveryCopy(file, "session-A-v1", "first", "session-A");
			fake.failWrites = true;
			writeRecoveryCopy(file, "session-A-v2", "second", "session-A");
			fake.failWrites = false;
			// Displaying V2 must not surface superseded V1 as actionable.
			expect(findActionableRecovery(file, "session-A-v2")).toBeNull();
		} finally {
			clearAllRecoveryCopies(file);
		}
	});

	test("acknowledging the current version retires superseded replicas", () => {
		const file = freshFile();
		const fake = makeFakeStorage();
		useStorage(fake);
		try {
			writeRecoveryCopy(file, "session-A-v1", "first", "session-A");
			fake.failWrites = true;
			writeRecoveryCopy(file, "session-A-v2", "second", "session-A");
			fake.failWrites = false;
			clearRecoveryForText(file, "session-A-v2");
			expect(readRecoveryCopy(file)).toBeNull();
		} finally {
			clearAllRecoveryCopies(file);
		}
	});

	test("acknowledging an older replica keeps the divergent current draft", () => {
		const file = freshFile();
		const fake = makeFakeStorage();
		useStorage(fake);
		try {
			writeRecoveryCopy(file, "session-A-v1", "first", "session-A");
			fake.failWrites = true;
			writeRecoveryCopy(file, "session-A-v2", "second", "session-A");
			fake.failWrites = false;
			clearRecoveryForText(file, "session-A-v1");
			expect(readRecoveryCopy(file)?.source).toBe("session-A-v2");
		} finally {
			clearAllRecoveryCopies(file);
		}
	});
});

// --- Vault-scoped recovery isolation -----------------------------------------

describe("vault-scoped recovery", () => {
	test("identical paths in different vaults stay isolated", async () => {
		const { setRecoveryVaultScope } = await import("../src/app/recoveryStore");
		const fake = makeFakeStorage();
		useStorage(fake);
		try {
			setRecoveryVaultScope("vaultA");
			writeRecoveryCopy("note.json", "vault-A-draft", "x", "s1");
			setRecoveryVaultScope("vaultB");
			expect(readRecoveryCopy("note.json")).toBeNull();
			writeRecoveryCopy("note.json", "vault-B-draft", "x", "s1");
			expect(readRecoveryCopy("note.json")?.source).toBe("vault-B-draft");
			setRecoveryVaultScope("vaultA");
			expect(readRecoveryCopy("note.json")?.source).toBe("vault-A-draft");
		} finally {
			setRecoveryVaultScope("vaultA");
			clearAllRecoveryCopies("note.json");
			setRecoveryVaultScope("vaultB");
			clearAllRecoveryCopies("note.json");
			setRecoveryVaultScope(null);
			useStorage(undefined);
		}
	});
});
