import { beforeAll, describe, expect, mock, test } from "bun:test";
import { DEFAULT_SETTINGS } from "../src/settingsModel";
import { createObsidianMock } from "./helpers/fakeObsidian";
import type DataEditorPluginType from "../src/main";
import type { DataEditorView as DataEditorViewType } from "../src/view/DataEditorView";
import type { PrepareUnloadFn } from "../src/app/closeOutcome";
import type { TFile, WorkspaceLeaf } from "obsidian";
import { makeFakeStorage, useStorage } from "./helpers/fakeStorage";

// Exercise the actual DataEditorView lifecycle with injected host services.
// The obsidian and react-dom/client modules are stubbed because there is no
// host or DOM in this suite; React rendering itself is not executed — the
// harness captures the rendered element props to drive the real
// onPrepareUnload registration path.

interface FakeElement {
	props: Record<string, unknown>;
}

const renders: FakeElement[] = [];
let unmountCalls = 0;
const notices: string[] = [];
// Read dynamically by the shared stub, so notices land here no matter which
// test file's mock factory served the "obsidian" specifier.
globalThis.__dataEditorNotices = notices;

type ViewConstructor = new (
	leaf: WorkspaceLeaf,
	plugin: DataEditorPluginType,
) => DataEditorViewType;

let ViewModule: { DataEditorView: ViewConstructor } | null = null;

function getViewClass(): ViewConstructor {
	if (!ViewModule) throw new Error("view module not loaded");
	return ViewModule.DataEditorView;
}

// Mocking and the dynamic import happen in beforeAll — not at top level —
// so other test files' top-level mock registrations cannot interleave with
// this file's module resolution.
beforeAll(async () => {
	void mock.module("obsidian", () => createObsidianMock());

	void mock.module("react-dom/client", () => ({
		createRoot: (_container: unknown) => ({
			render: (el: unknown) => {
				renders.push(el as FakeElement);
			},
			unmount: () => {
				unmountCalls += 1;
			},
		}),
	}));

	const imported = (await import("../src/view/DataEditorView")) as unknown as {
		DataEditorView: ViewConstructor;
	};
	ViewModule = { DataEditorView: imported.DataEditorView };
});

interface VaultHandler {
	event: string;
	callback: (...args: Array<unknown>) => void;
}

function makeHarness(
	diskByPath: Record<string, string>,
	overrides?: { read?: (file: { path: string }) => Promise<string> },
) {
	const fireModify = (path: string): void => {
		for (const handler of handlers) if (handler.event === "modify") handler.callback({ path });
	};
	const handlers: VaultHandler[] = [];
	const offrefs: unknown[] = [];
	const reads: string[] = [];
	let refSeq = 0;
	const vault = {
		read: (file: { path: string }) => {
			reads.push(file.path);
			if (overrides?.read) return overrides.read(file);
			const text = diskByPath[file.path];
			if (text === undefined) return Promise.reject(new Error("not found"));
			return Promise.resolve(text);
		},
		on: (event: string, callback: (...args: Array<unknown>) => void) => {
			const ref = { event, id: (refSeq += 1) };
			handlers.push({ event, callback });
			return ref;
		},
		offref: (ref: unknown) => {
			offrefs.push(ref);
		},
		adapter: { read: (path: string) => Promise.resolve(diskByPath[path] ?? "") },
		// Mirrors Vault.process: read-modify-write, then emit "modify" before
		// the returned promise settles (the self-save echo).
		process: (file: { path: string }, fn: (data: string) => string) => {
			const next = fn(diskByPath[file.path] ?? "");
			if (next !== diskByPath[file.path]) {
				diskByPath[file.path] = next;
				fireModify(file.path);
			}
			return Promise.resolve(next);
		},
	};
	const leaf = { app: { vault } };
	const plugin = {
		getSettingsSnapshot: () => ({ ...DEFAULT_SETTINGS }),
		subscribeToSettings: () => () => undefined,
	};
	const view = new (getViewClass())(
		leaf as unknown as WorkspaceLeaf,
		plugin as unknown as DataEditorPluginType,
	);
	return { view, vault, handlers, offrefs, reads, fireModify };
}

function tfile(path: string): TFile {
	const name = path.split("/").pop() ?? path;
	// Test fake standing in for a vault file; never a real TFile narrow.

	return { path, name, extension: name.split(".").pop() ?? "" } as unknown as TFile;
}

function lastRenderProps(): Record<string, unknown> {
	const last = renders[renders.length - 1];
	if (!last) throw new Error("no render captured");
	return last.props;
}

function registerPrepareUnload(prepare: PrepareUnloadFn): void {
	const onPrepareUnload = lastRenderProps()["onPrepareUnload"] as
		| ((register: PrepareUnloadFn | null) => void)
		| undefined;
	if (typeof onPrepareUnload !== "function") throw new Error("onPrepareUnload not provided");
	onPrepareUnload(prepare);
}

function loadedSessionOf(view: DataEditorViewType): { file: { path: string } } | null {
	return (view as unknown as { loadedDataFile: { file: { path: string } } | null })
		.loadedDataFile;
}

function resetSpies(): void {
	renders.length = 0;
	unmountCalls = 0;
	notices.length = 0;
}

describe("view honors blocked close results", () => {
	test("blocked unload retains the session instead of unmounting", async () => {
		resetSpies();
		const { view } = makeHarness({ "note.json": '{"a":1}' });
		await view.onLoadFile(tfile("note.json"));
		expect(renders.length).toBe(1);
		registerPrepareUnload(() => Promise.resolve({ kind: "blocked", reason: "disk down" }));
		await view.onUnloadFile(tfile("note.json"));
		expect(unmountCalls).toBe(0);
		expect(loadedSessionOf(view)).not.toBeNull();
		expect(notices.some((m) => m.includes("could not save or preserve"))).toBe(true);
	});

	test("blocked file switch aborts replacement and keeps the old session", async () => {
		resetSpies();
		const { view, reads } = makeHarness({ "a.json": '{"a":1}', "b.json": '{"b":2}' });
		await view.onLoadFile(tfile("a.json"));
		expect(reads).toEqual(["a.json"]);
		registerPrepareUnload(() => Promise.resolve({ kind: "blocked", reason: "disk down" }));
		await view.onLoadFile(tfile("b.json"));
		expect(reads).toEqual(["a.json"]);
		expect(unmountCalls).toBe(0);
		expect(renders.length).toBe(1);
		expect(loadedSessionOf(view)?.file.path).toBe("a.json");
	});

	test("successful close still tears down", async () => {
		resetSpies();
		const { view } = makeHarness({ "note.json": '{"a":1}' });
		await view.onLoadFile(tfile("note.json"));
		registerPrepareUnload(() => Promise.resolve({ kind: "saved", revision: 3 }));
		await view.onUnloadFile(tfile("note.json"));
		expect(unmountCalls).toBe(1);
		expect(loadedSessionOf(view)).toBeNull();
	});

	test("successful switch loads the incoming file", async () => {
		resetSpies();
		const { view, reads } = makeHarness({ "a.json": '{"a":1}', "b.json": '{"b":2}' });
		await view.onLoadFile(tfile("a.json"));
		registerPrepareUnload(() => Promise.resolve({ kind: "saved", revision: 3 }));
		await view.onLoadFile(tfile("b.json"));
		expect(reads).toEqual(["a.json", "b.json"]);
		expect(renders.length).toBe(2);
	});

	test("edits during a delayed incoming read are preserved before replacement", async () => {
		resetSpies();
		const fake = makeFakeStorage();
		useStorage(fake);
		const disk: Record<string, string> = { "a.json": '{"ok":true}', "b.json": '{"b":2}' };
		let current = '{"ok":true}';
		let acknowledged = '{"ok":true}';
		let prepareCalls = 0;
		let releaseRead!: (text: string) => void;
		const readGate = new Promise<string>((resolve) => {
			releaseRead = resolve;
		});
		const { view } = makeHarness(disk, {
			read: (file) => (file.path === "b.json" ? readGate : Promise.resolve(disk[file.path] ?? "")),
		});
		try {
			await view.onLoadFile(tfile("a.json"));
			const { prepareSessionUnload } = await import("../src/app/sessionClose");
			const { readRecoveryCopy } = await import("../src/app/recoveryStore");
			registerPrepareUnload(() => {
				prepareCalls += 1;
				return prepareSessionUnload({
					filePath: "a.json",
					sessionId: "view-test-session",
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
					getSavedSource: () => acknowledged,
					flush: () => Promise.resolve(),
					saveNow: (text) => {
						disk["a.json"] = text;
						acknowledged = text;
						return Promise.resolve();
					},
				});
			});
			const switching = view.onLoadFile(tfile("b.json"));
			// The old draft turns invalid while the incoming read is pending.
			current = "{invalid";
			releaseRead('{"b":2}');
			await switching;
			// The valid disk file survives; the late invalid draft is recovered,
			// not written through the normal save path — and the switch still
			// completes because the draft is durably preserved.
		expect(disk["a.json"]).toBe('{"ok":true}');
		expect(prepareCalls).toBe(2);
		expect(readRecoveryCopy("a.json")?.source).toBe("{invalid");
		expect(loadedSessionOf(view)?.file.path).toBe("b.json");
		expect(renders.length).toBe(2);
		} finally {
			useStorage(undefined);
		}
	});

	test("same-file reload mounts the snapshot refreshed after late preservation", async () => {
		resetSpies();
		const fake = makeFakeStorage();
		useStorage(fake);
		const disk: Record<string, string> = { "a.json": "{}" };
		let current = "{}";
		let acknowledged = "{}";
		let readCalls = 0;
		let releaseRead!: (text: string) => void;
		const readGate = new Promise<string>((resolve) => {
			releaseRead = resolve;
		});
		try {
			const { view } = makeHarness(disk, {
				read: (file) => {
					readCalls += 1;
					if (readCalls === 2) return readGate;
					return Promise.resolve(disk[file.path] ?? "");
				},
			});
			await view.onLoadFile(tfile("a.json"));
			const { prepareSessionUnload } = await import("../src/app/sessionClose");
			registerPrepareUnload(() => {
				return prepareSessionUnload({
					filePath: "a.json",
					sessionId: "view-test-session",
					canPersistSource: () => true,
					getRevision: () => 1,
					getCurrentSource: () => current,
					getSavedSource: () => acknowledged,
					flush: () => Promise.resolve(),
					saveNow: (text) => {
						disk["a.json"] = text;
						acknowledged = text;
						return Promise.resolve();
					},
				});
			});
			const reloading = view.onLoadFile(tfile("a.json"));
			// A late edit lands while the incoming read is pending; the
			// second preservation writes it, and the reload must mount the
			// refreshed disk content rather than the stale capture.
			current = '{"late":true}';
			releaseRead("{}");
			await reloading;
			expect(disk["a.json"]).toBe('{"late":true}');
			const session = loadedSessionOf(view) as unknown as { source: string; baseline: string };
			expect(session.source).toBe('{"late":true}');
			expect(session.baseline).toBe('{"late":true}');
		} finally {
			useStorage(undefined);
		}
	});
});

describe("schema file watching", () => {
	test("modify, delete, rename-away, and recreate invalidate", () => {
		resetSpies();
		const { view, handlers, offrefs } = makeHarness({});
		let calls = 0;
		const stop = (
			view as unknown as {
				watchVaultFile: (path: string, listener: () => void) => () => void;
			}
		).watchVaultFile("schemas/a.json", () => {
			calls += 1;
		});
		const fire = (event: string, ...args: Array<unknown>) => {
			for (const h of handlers) {
				if (h.event === event) h.callback(...args);
			}
		};
		fire("modify", { path: "schemas/a.json" });
		expect(calls).toBe(1);
		fire("modify", { path: "schemas/other.json" });
		expect(calls).toBe(1);
		fire("rename", { path: "schemas/b.json" }, "schemas/a.json");
		expect(calls).toBe(2);
		fire("rename", { path: "schemas/b.json" }, "schemas/unrelated.json");
		expect(calls).toBe(2);
		fire("delete", { path: "schemas/a.json" });
		expect(calls).toBe(3);
		fire("create", { path: "schemas/a.json" });
		expect(calls).toBe(4);
		fire("create", { path: "schemas/other.json" });
		expect(calls).toBe(4);
		stop();
		expect(offrefs.length).toBe(4);
	});
});

describe("view reacts to external file changes", () => {
	async function settle(): Promise<void> {
		for (let i = 0; i < 5; i++) await Promise.resolve();
	}

	type Handler = (diskText: string, matchesBaseline: boolean) => "adopted" | "kept-draft";

	/** Records external (non-baseline) texts offered to the editor; baseline checks go to `baseline`. */
	function registerExternalChange(
		handler: (diskText: string) => "adopted" | "kept-draft",
	): string[] & { baseline: string[] } {
		const seen = Object.assign([] as string[], { baseline: [] as string[] });
		const register = lastRenderProps()["onExternalChange"] as
			| ((fn: Handler | null) => void)
			| undefined;
		if (typeof register !== "function") throw new Error("onExternalChange not provided");
		register((diskText, matchesBaseline) => {
			if (matchesBaseline) {
				seen.baseline.push(diskText);
				return "adopted";
			}
			seen.push(diskText);
			return handler(diskText);
		});
		return seen;
	}

	function save(text: string): Promise<void> {
		return (lastRenderProps()["onSave"] as (text: string) => Promise<void>)(text);
	}

	test("an external write is offered to the editor and adopted as the new baseline", async () => {
		resetSpies();
		const disk: Record<string, string> = { "note.json": '{"a":1}' };
		const { view, fireModify } = makeHarness(disk);
		await view.onLoadFile(tfile("note.json"));
		const seen = registerExternalChange(() => "adopted");
		disk["note.json"] = '{"a":2}';
		fireModify("note.json");
		await settle();
		expect([...seen]).toEqual(['{"a":2}']);
		// Adopted text is the new baseline, so the next save is not a conflict.
		await save('{"a":3}');
		expect(disk["note.json"]).toBe('{"a":3}');
	});

	test("the editor's own save does not count as an external change", async () => {
		resetSpies();
		const disk: Record<string, string> = { "note.json": '{"a":1}' };
		const { view } = makeHarness(disk);
		await view.onLoadFile(tfile("note.json"));
		const seen = registerExternalChange(() => "adopted");
		await save('{"a":5}');
		await settle();
		expect(disk["note.json"]).toBe('{"a":5}');
		expect([...seen]).toEqual([]);
	});

	test("a kept draft never overwrites the external change", async () => {
		resetSpies();
		const disk: Record<string, string> = { "note.json": '{"a":1}' };
		const { view, fireModify } = makeHarness(disk);
		await view.onLoadFile(tfile("note.json"));
		const seen = registerExternalChange(() => "kept-draft");
		disk["note.json"] = '{"theirs":true}';
		fireModify("note.json");
		await settle();
		expect([...seen]).toEqual(['{"theirs":true}']);
		let saveError: unknown = null;
		try {
			await save('{"mine":true}');
		} catch (error) {
			saveError = error;
		}
		expect(String(saveError)).toContain("changed outside Data Editor");
		expect(disk["note.json"]).toBe('{"theirs":true}');
	});

	test("changes to other files are ignored", async () => {
		resetSpies();
		const disk: Record<string, string> = { "note.json": '{"a":1}', "other.json": "{}" };
		const { view, fireModify } = makeHarness(disk);
		await view.onLoadFile(tfile("note.json"));
		const seen = registerExternalChange(() => "adopted");
		disk["other.json"] = '{"x":1}';
		fireModify("other.json");
		await settle();
		expect([...seen]).toEqual([]);
	});

	test("a stale read overtaken by a newer save is discarded", async () => {
		resetSpies();
		const disk: Record<string, string> = { "note.json": '{"a":1}' };
		let noteReads = 0;
		let releaseStale!: (text: string) => void;
		const staleRead = new Promise<string>((resolve) => {
			releaseStale = resolve;
		});
		const { view, fireModify } = makeHarness(disk, {
			read: (file) => {
				if (file.path === "note.json" && ++noteReads === 2) return staleRead;
				return Promise.resolve(disk[file.path] ?? "");
			},
		});
		await view.onLoadFile(tfile("note.json"));
		const seen = registerExternalChange(() => "adopted");
		fireModify("note.json");
		await settle();
		await save('{"a":2}');
		releaseStale('{"a":1,"stale":true}');
		await settle();
		expect([...seen]).toEqual([]);
		expect(disk["note.json"]).toBe('{"a":2}');
		await save('{"a":3}');
		expect(disk["note.json"]).toBe('{"a":3}');
	});

	test("a change that arrives before the editor registers is delivered on registration", async () => {
		resetSpies();
		const disk: Record<string, string> = { "note.json": '{"a":1}' };
		const { view, fireModify } = makeHarness(disk);
		await view.onLoadFile(tfile("note.json"));
		disk["note.json"] = '{"early":true}';
		fireModify("note.json");
		await settle();
		const seen = registerExternalChange(() => "adopted");
		await settle();
		expect([...seen]).toEqual(['{"early":true}']);
	});

	test("disk reverting to the saved text is reported as matching the baseline", async () => {
		resetSpies();
		const disk: Record<string, string> = { "note.json": '{"a":1}' };
		const { view, fireModify } = makeHarness(disk);
		await view.onLoadFile(tfile("note.json"));
		const seen = registerExternalChange(() => "kept-draft");
		disk["note.json"] = '{"theirs":true}';
		fireModify("note.json");
		await settle();
		disk["note.json"] = '{"a":1}';
		fireModify("note.json");
		await settle();
		expect([...seen]).toEqual(['{"theirs":true}']);
		expect(seen.baseline).toEqual(['{"a":1}']);
		await save('{"mine":true}');
		expect(disk["note.json"]).toBe('{"mine":true}');
	});
});

describe("view follows a rename of the open file", () => {
	test("re-renders with the new path and keeps the same session", async () => {
		resetSpies();
		const { view, handlers } = makeHarness({ "a.json": '{"a":1}' });
		const file = tfile("a.json");
		await view.onLoadFile(file);
		const before = renders.length;
		(file as unknown as { path: string; name: string }).path = "b.json";
		(file as unknown as { path: string; name: string }).name = "b.json";
		for (const handler of handlers) if (handler.event === "rename") handler.callback(file, "a.json");
		expect(renders.length).toBe(before + 1);
		expect(lastRenderProps()["filePath"]).toBe("b.json");
		expect(unmountCalls).toBe(0);
		// A rename of some other file does not re-render.
		for (const handler of handlers) if (handler.event === "rename") handler.callback(tfile("c.json"), "x.json");
		expect(renders.length).toBe(before + 1);
	});
});
