import { beforeAll, describe, expect, mock, test } from "bun:test";
import { act, createElement } from "react";
import { DEFAULT_SETTINGS, type DataEditorSettings } from "../src/settingsModel";
import { createObsidianMock } from "./helpers/fakeObsidian";
import { createSourceEditorStub } from "./helpers/fakeSourceEditor";
import { setupHappyDom } from "./helpers/fakeDom";
import { clearAllRecoveryCopies, writeRecoveryCopy } from "../src/app/recoveryStore";

// App-level history suite driven through a real DOM (happy-dom): tree
// edits via row buttons and scalar inputs, source edits via the editor
// double's textarea, undo/redo via toolbar buttons and Mod-Z/Mod-Y
// keydowns. This exercises the actual component wiring — alternating tree
// edits, source edits, toolbar undo/redo, source-routed undo, and mode
// switches must behave as ONE coherent history.

const window = setupHappyDom();

type AppComponent = typeof import("../src/app/DataEditorApp").default;

let App: AppComponent | null = null;

void mock.module("obsidian", () => createObsidianMock());
void mock.module("../src/components/CodeMirrorSource", () => ({
	default: createSourceEditorStub(),
}));

beforeAll(async () => {
	const [app, reactDom] = await Promise.all([
		import("../src/app/DataEditorApp"),
		import("react-dom/client"),
	]);
	App = app.default;
	createRootRef.current = reactDom.createRoot;
});

const createRootRef: { current: null | ((container: Element) => { render: (n: unknown) => void; unmount: () => void }) } = {
	current: null,
};

const INITIAL = '{"a":0,"b":0}';

function testSettings(): DataEditorSettings {
	return { ...DEFAULT_SETTINGS, autoSave: false };
}

interface MountedApp {
	container: HTMLDivElement;
	saved: string[];
	/** Simulate the host reporting new disk contents written by another app. */
	externalChange: (diskText: string, matchesBaseline?: boolean) => Promise<string | null>;
	/** Re-render with a new file path, as the view does after a rename. */
	rename: (filePath: string) => Promise<void>;
	unmount: () => Promise<void>;
}

async function mountApp(initialSource: string = INITIAL): Promise<MountedApp> {
	const AppC = App;
	const createRoot = createRootRef.current;
	if (!AppC || !createRoot) throw new Error("app not loaded");
	const saved: string[] = [];
	let externalHandler: ((diskText: string, matchesBaseline: boolean) => string) | null = null;
	// happy-dom nodes are cast once here so the helpers below stay in DOM-lib types.
	const container = window.document.createElement("div") as unknown as HTMLDivElement;
	(window.document.body as unknown as HTMLElement).appendChild(container);
	const root = createRoot(container);
	const render = (filePath: string) =>
		root.render(
			createElement(AppC, {
				initialSource,
				format: "json",
				filePath,
				settings: testSettings(),
				onSave: (text: string) => {
					saved.push(text);
					return Promise.resolve();
				},
				onExternalChange: (handler: ((diskText: string, matchesBaseline: boolean) => string) | null) => {
					externalHandler = handler;
				},
			}),
		);
	await act(async () => {
		render("history-test.json");
	});
	return {
		container,
		saved,
		rename: async (filePath: string) => {
			await act(async () => {
				render(filePath);
			});
		},
		externalChange: async (diskText: string, matchesBaseline = false) => {
			let outcome: string | null = null;
			await act(async () => {
				outcome = externalHandler ? externalHandler(diskText, matchesBaseline) : null;
			});
			return outcome;
		},
		unmount: async () => {
			await act(async () => {
				root.unmount();
			});
			container.remove();
		},
	};
}

function query(container: ParentNode, selector: string): Element {
	const el = container.querySelector(selector);
	if (!el) throw new Error(`missing element: ${selector}`);
	return el;
}

function queryAll(container: ParentNode, selector: string): Element[] {
	const list: NodeListOf<Element> = container.querySelectorAll(selector);
	const out: Element[] = [];
	list.forEach((el) => {
		out.push(el);
	});
	return out;
}

function domEvent(event: unknown): Event {
	return event as Event;
}

async function click(el: Element): Promise<void> {
	await act(async () => {
		el.dispatchEvent(domEvent(new window.MouseEvent("click", { bubbles: true })));
	});
}

function setFieldValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
	// Bypass React's value tracker with the native setter so the input
	// event registers as a user edit; direct assignment is swallowed.
	const proto =
		el instanceof window.HTMLTextAreaElement
			? window.HTMLTextAreaElement.prototype
			: window.HTMLInputElement.prototype;
	// eslint-disable-next-line @typescript-eslint/unbound-method -- intentional native setter extraction for change simulation
	const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
	if (!setter) throw new Error("no native value setter");
	setter.call(el, value);
	el.dispatchEvent(domEvent(new window.Event("input", { bubbles: true })));
}

async function typeSource(container: ParentNode, text: string): Promise<void> {
	const area = query(container, "textarea.data-editor-source-double") as HTMLTextAreaElement;
	await act(async () => {
		setFieldValue(area, text);
	});
}

async function keydown(el: Element, key: string, mods: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean } = {}): Promise<void> {
	await act(async () => {
		el.dispatchEvent(
			domEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...mods })),
		);
	});
}

function sourceText(container: ParentNode): string {
	const area = query(container, "textarea.data-editor-source-double") as HTMLTextAreaElement;
	return area.value;
}

/** Commit a tree scalar edit through the row UI: open editor, type, Enter. */
async function treeEditScalar(container: ParentNode, buttonIndex: number, text: string): Promise<void> {
	const buttons = queryAll(container, 'button[title="Edit value"]');
	const button = buttons[buttonIndex];
	if (!button) throw new Error("no edit-value button");
	await click(button);
	const input = query(container, ".data-editor-scalar-input") as HTMLInputElement;
	await act(async () => {
		setFieldValue(input, text);
	});
	await keydown(input, "Enter");
}

async function clickButtonByText(container: ParentNode, text: string): Promise<Element> {
	const buttons = queryAll(container, ".data-editor-container button");
	const target = buttons.find((b) => b.textContent?.trim() === text);
	if (!target) throw new Error(`missing button: ${text}`);
	await click(target);
	return target;
}

describe("single shared editing history through the DOM", () => {
	test("toolbar undo walks back through source edits before tree edits", async () => {
		const app = await mountApp();
		try {
			expect(sourceText(app.container)).toBe(INITIAL);
			await treeEditScalar(app.container, 0, "1");
			const afterTreeEdit = sourceText(app.container);
			expect(afterTreeEdit).not.toBe(INITIAL);
			// Tree edits splice the source: untouched formatting stays compact
			// (the default "trailing newline" setting adds the final newline).
			expect(afterTreeEdit).toBe('{"a":1,"b":0}\n');

			await typeSource(app.container, '{"a": 1, "b": 2}');
			expect(sourceText(app.container)).toBe('{"a": 1, "b": 2}');

			// Undo reverses the source edit first — it must not skip over it
			// and silently drop the intervening typing.
			await click(query(app.container, 'button[aria-label="Undo"]'));
			expect(sourceText(app.container)).toBe(afterTreeEdit);
			await click(query(app.container, 'button[aria-label="Undo"]'));
			expect(sourceText(app.container)).toBe(INITIAL);

			await click(query(app.container, 'button[aria-label="Redo"]'));
			expect(sourceText(app.container)).toBe(afterTreeEdit);
			await click(query(app.container, 'button[aria-label="Redo"]'));
			expect(sourceText(app.container)).toBe('{"a": 1, "b": 2}');
		} finally {
			await app.unmount();
		}
	});

	test("rapid typing bursts form one transaction; structured edits break the chain", async () => {
		const app = await mountApp();
		try {
			await typeSource(app.container, '{"a":1,"b":0}');
			await typeSource(app.container, '{"a":2,"b":0}');
			// One undo for the whole burst, not one per keystroke batch.
			await click(query(app.container, 'button[aria-label="Undo"]'));
			expect(sourceText(app.container)).toBe(INITIAL);

			await treeEditScalar(app.container, 0, "5");
			const afterTreeEdit = sourceText(app.container);
			await typeSource(app.container, '{"a": 5, "b": 1}');
			await typeSource(app.container, '{"a": 5, "b": 2}');
			await click(query(app.container, 'button[aria-label="Undo"]'));
			expect(sourceText(app.container)).toBe(afterTreeEdit);
			await click(query(app.container, 'button[aria-label="Undo"]'));
			expect(sourceText(app.container)).toBe(INITIAL);
		} finally {
			await app.unmount();
		}
	});

	test("Mod-Z / Mod-Y in the source editor act on the shared stack", async () => {
		const app = await mountApp();
		try {
			await typeSource(app.container, '{"a": 5, "b": 0}');
			const area = query(app.container, "textarea.data-editor-source-double");
			await keydown(area, "z", { ctrlKey: true });
			expect(sourceText(app.container)).toBe(INITIAL);
			await keydown(area, "y", { ctrlKey: true });
			expect(sourceText(app.container)).toBe('{"a": 5, "b": 0}');
			// And toolbar undo agrees about where the stack stands.
			await click(query(app.container, 'button[aria-label="Undo"]'));
			expect(sourceText(app.container)).toBe(INITIAL);
		} finally {
			await app.unmount();
		}
	});

	test("source text and history survive mode switches", async () => {
		const app = await mountApp();
		try {
			await typeSource(app.container, '{"a": 7, "b": 0}');
			const treeButton = query(app.container, 'button[title="Tree mode"]');
			await click(treeButton);
			await clickButtonByText(app.container, "Source");
			expect(sourceText(app.container)).toBe('{"a": 7, "b": 0}');
			await click(query(app.container, 'button[aria-label="Undo"]'));
			expect(sourceText(app.container)).toBe(INITIAL);
		} finally {
			await app.unmount();
		}
	});

	test("restoring a recovery draft abandons the redo branch", async () => {
		writeRecoveryCopy("history-test.json", '{"r":true}', "earlier failure", "other-pane");
		const app = await mountApp();
		try {
			expect(query(app.container, ".data-editor-recovery-banner")).not.toBeNull();
			await typeSource(app.container, '{"a": 1, "b": 0}');
			await click(query(app.container, 'button[aria-label="Undo"]'));
			expect(sourceText(app.container)).toBe(INITIAL);
			expect(
				(query(app.container, 'button[aria-label="Redo"]') as HTMLButtonElement).disabled,
			).toBe(false);
			await clickButtonByText(app.container, "Restore draft");
			expect(sourceText(app.container)).toBe('{"r":true}');
			// The pre-restore redo branch must be gone.
			expect(
				(query(app.container, 'button[aria-label="Redo"]') as HTMLButtonElement).disabled,
			).toBe(true);
			await click(query(app.container, 'button[aria-label="Undo"]'));
			expect(sourceText(app.container)).toBe(INITIAL);
		} finally {
			await app.unmount();
			clearAllRecoveryCopies("history-test.json");
		}
	});

	test("one-result search navigation recenters the window after selection", async () => {
		// Large DOM: allow extra time for the windowed renders.
		const items: number[] = [];
		for (let i = 0; i < 2500; i++) items.push(i);
		const app = await mountApp(JSON.stringify(items));
		try {
			const searchBox = query(app.container, 'input[aria-label="Search keys, values, and paths"]');
			await act(async () => {
				setFieldValue(searchBox as HTMLInputElement, "2499");
			});
			// Select the root row, handing window control to selection: the
			// distant match leaves the rendered window.
			const rows = queryAll(app.container, ".data-editor-row");
			if (!rows[0]) throw new Error("no rows rendered");
			await click(rows[0]);
			expect(query(app.container, ".data-editor-tree").textContent ?? "").not.toContain("2499");
			// A single Next traversal hands control back to the match even
			// though the result index cannot advance.
			await click(query(app.container, 'button[title="Next search result"]'));
			expect(query(app.container, ".data-editor-tree").textContent ?? "").toContain("2499");
		} finally {
			await app.unmount();
		}
	}, 30000);
});

describe("tree editing and navigation", () => {
	test.each(['{"rate":1.00}', '{"rate":-0}'])("leaving an unchanged number preserves %s and its history", async (original) => {
		const app = await mountApp(original);
		try {
			await click(query(app.container, 'button[title="Edit value"]'));
			await keydown(query(app.container, '[aria-label="Edit number value"]'), "Enter");
			expect(sourceText(app.container)).toBe(original);
			expect(query(app.container, 'button[aria-label="Undo"]').hasAttribute("disabled")).toBe(true);
			expect(query(app.container, 'button[aria-label="Save now"]').hasAttribute("disabled")).toBe(true);
		} finally {
			await app.unmount();
		}
	});

	test("type selection converts the selected scalar through shared undo history", async () => {
		const app = await mountApp('{"enabled":"true"}');
		try {
			const row = query(app.container, '[role="treeitem"][aria-level="2"]');
			await click(row);
			const select = query(row, 'select[aria-label="Convert type"]') as HTMLSelectElement;
			await act(async () => {
				select.value = "boolean";
				select.dispatchEvent(domEvent(new window.Event("change", { bubbles: true })));
			});
			expect(JSON.parse(sourceText(app.container))).toEqual({ enabled: true });
			await click(query(app.container, 'button[aria-label="Undo"]'));
			expect(sourceText(app.container)).toBe('{"enabled":"true"}');
		} finally {
			await app.unmount();
		}
	});

	test("keyboard navigation visits children, parents and endpoints", async () => {
		const app = await mountApp('{"group":{"first":1},"last":2}');
		try {
			const tree = query(app.container, '[role="tree"]');
			const selectedKey = () => query(tree, '[aria-selected="true"] .data-editor-key').textContent;
			await keydown(tree, "Home");
			expect(selectedKey()).toBe("root");
			await keydown(tree, "ArrowRight");
			expect(selectedKey()).toBe("group");
			await keydown(tree, "ArrowRight");
			expect(selectedKey()).toBe("first");
			await keydown(tree, "ArrowLeft");
			expect(selectedKey()).toBe("group");
			await keydown(tree, "ArrowLeft");
			expect(query(tree, '[aria-selected="true"]').getAttribute("aria-expanded")).toBe("false");
			await keydown(tree, "End");
			expect(selectedKey()).toBe("last");
		} finally {
			await app.unmount();
		}
	});

	test("repeating a single search result reveals it after its branch was collapsed", async () => {
		const app = await mountApp('{"group":{"name":"needle"}}');
		try {
			const search = query(app.container, 'input[type="search"]') as HTMLInputElement;
			await act(async () => { setFieldValue(search, "needle"); });
			expect(query(app.container, '[aria-current="true"] .data-editor-key').textContent).toBe("name");
			await click(query(app.container, 'button[aria-label="Collapse all"]'));
			expect(app.container.querySelector('[aria-current="true"]')).toBeNull();
			await keydown(search, "Enter");
			expect(query(app.container, '[aria-current="true"] .data-editor-key').textContent).toBe("name");
			await keydown(search, "Escape");
			expect(search.value).toBe("");
			expect(app.container.querySelector('[aria-current="true"]')).toBeNull();
		} finally {
			await app.unmount();
		}
	});

	test("parse errors show the active source mode and recover the preferred split", async () => {
		const app = await mountApp();
		try {
			await clickButtonByText(app.container, "Split");
			await typeSource(app.container, '{"');
			expect(query(app.container, '.data-editor-mode-switch [aria-pressed="true"]').textContent).toBe("Source");
			expect(query(app.container, 'button[title^="Tree mode"]').hasAttribute("disabled")).toBe(true);
			expect(app.container.querySelector('input[type="search"]')).toBeNull();
			await typeSource(app.container, INITIAL);
			expect(query(app.container, '.data-editor-mode-switch [aria-pressed="true"]').textContent).toBe("Split");
			expect(app.container.querySelector('input[type="search"]')).not.toBeNull();
		} finally {
			await app.unmount();
		}
	});
});

describe("external file changes", () => {
	test("a clean editor reloads the new disk contents and drops stale undo", async () => {
		const app = await mountApp();
		try {
			expect(await app.externalChange('{"a":9,"b":9}')).toBe("adopted");
			expect(sourceText(app.container)).toBe('{"a":9,"b":9}');
			expect(query(app.container, 'button[aria-label="Undo"]').hasAttribute("disabled")).toBe(true);
			expect(app.container.textContent).not.toContain("changed outside Data Editor");
		} finally {
			await app.unmount();
		}
	});

	test("unsaved edits are kept and the conflict is reported immediately", async () => {
		const app = await mountApp();
		try {
			await typeSource(app.container, '{"a":1,"b":0}');
			expect(await app.externalChange('{"theirs":true}')).toBe("kept-draft");
			expect(sourceText(app.container)).toBe('{"a":1,"b":0}');
			expect(app.container.textContent).toContain("changed outside Data Editor");
			// The other app reverts its change: the conflict is gone, the draft stays.
			expect(await app.externalChange(INITIAL, true)).toBe("adopted");
			expect(app.container.textContent).not.toContain("changed outside Data Editor");
			expect(sourceText(app.container)).toBe('{"a":1,"b":0}');
		} finally {
			await app.unmount();
		}
	});

	test("disk catching up with the draft marks the editor saved", async () => {
		const app = await mountApp();
		try {
			await typeSource(app.container, '{"a":1,"b":0}');
			expect(await app.externalChange('{"a":1,"b":0}')).toBe("adopted");
			expect(sourceText(app.container)).toBe('{"a":1,"b":0}');
		} finally {
			await app.unmount();
		}
	});
});

describe("renaming the open file", () => {
	test("keeps unsaved edits and history", async () => {
		const app = await mountApp();
		try {
			await typeSource(app.container, '{"a":5,"b":0}');
			await app.rename("renamed.json");
			expect(sourceText(app.container)).toBe('{"a":5,"b":0}');
			expect(query(app.container, 'button[aria-label="Undo"]').hasAttribute("disabled")).toBe(false);
		} finally {
			await app.unmount();
		}
	});
});
