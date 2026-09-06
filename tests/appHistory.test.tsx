import { beforeAll, describe, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import { act, createElement } from "react";
import { DEFAULT_SETTINGS, type DataEditorSettings } from "../src/settingsModel";
import { createObsidianMock } from "./helpers/fakeObsidian";
import { createSourceEditorStub } from "./helpers/fakeSourceEditor";

// App-level history suite driven through a real DOM (happy-dom): tree
// edits via row buttons and scalar inputs, source edits via the editor
// double's textarea, undo/redo via toolbar buttons and Mod-Z/Mod-Y
// keydowns. This exercises the actual component wiring — alternating tree
// edits, source edits, toolbar undo/redo, source-routed undo, and mode
// switches must behave as ONE coherent history.

const window = new Window({ url: "http://localhost/" });
const g = globalThis as Record<string, unknown>;
g.window = window;
g.document = window.document;
g.HTMLElement = window.HTMLElement;
g.Element = window.Element;
g.Node = window.Node;
g.HTMLInputElement = window.HTMLInputElement;
g.HTMLTextAreaElement = window.HTMLTextAreaElement;
g.HTMLButtonElement = window.HTMLButtonElement;
g.HTMLSelectElement = window.HTMLSelectElement;
g.HTMLDivElement = window.HTMLDivElement;
g.HTMLSpanElement = window.HTMLSpanElement;
g.DocumentFragment = window.DocumentFragment;
g.Event = window.Event;
g.KeyboardEvent = window.KeyboardEvent;
g.MouseEvent = window.MouseEvent;
g.FocusEvent = window.FocusEvent;
g.CustomEvent = window.CustomEvent;
g.navigator = window.navigator;
g.requestAnimationFrame = window.requestAnimationFrame.bind(window);
g.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);
g.IS_REACT_ACT_ENVIRONMENT = true;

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
	unmount: () => Promise<void>;
}

async function mountApp(initialSource: string = INITIAL): Promise<MountedApp> {
	const AppC = App;
	const createRoot = createRootRef.current;
	if (!AppC || !createRoot) throw new Error("app not loaded");
	const saved: string[] = [];
	// happy-dom nodes are cast once here so the helpers below stay in DOM-lib types.
	const container = window.document.createElement("div") as unknown as HTMLDivElement;
	(window.document.body as unknown as HTMLElement).appendChild(container);
	const root = createRoot(container);
	await act(async () => {
		root.render(
			createElement(AppC, {
				initialSource,
				format: "json",
				filePath: "history-test.json",
				settings: testSettings(),
				onSave: (text: string) => {
					saved.push(text);
					return Promise.resolve();
				},
			}),
		);
	});
	return {
		container,
		saved,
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

function clickButtonByText(container: ParentNode, text: string): Promise<Element | null> {
	const buttons = queryAll(container, ".data-editor-toolbar button");
	const target = buttons.find((b) => b.textContent?.trim() === text) ?? null;
	if (!target) return Promise.resolve(null);
	return click(target).then(() => target);
}

describe("single shared editing history through the DOM", () => {
	test("toolbar undo walks back through source edits before tree edits", async () => {
		const app = await mountApp();
		try {
			expect(sourceText(app.container)).toBe(INITIAL);
			await treeEditScalar(app.container, 0, "1");
			const afterTreeEdit = sourceText(app.container);
			expect(afterTreeEdit).not.toBe(INITIAL);
			expect(afterTreeEdit).toContain('"a": 1');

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
});
