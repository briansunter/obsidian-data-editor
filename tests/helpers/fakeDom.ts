import { Window } from "happy-dom";

/**
 * Shared happy-dom setup for DOM-driven suites. Assigns the globals once;
 * importing this module has no interplay with mock.module registrations.
 */
export function setupHappyDom(): Window {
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
	g.InputEvent = window.InputEvent;
	g.MutationObserver = window.MutationObserver;
	g.ResizeObserver = window.ResizeObserver;
	g.getComputedStyle = window.getComputedStyle.bind(window);
	g.getSelection = () => window.getSelection();
	g.navigator = window.navigator;
	g.requestAnimationFrame = window.requestAnimationFrame.bind(window);
	g.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);
	g.IS_REACT_ACT_ENVIRONMENT = true;
	return window;
}
