/**
 * Shared obsidian stub for tests. Bun shares mocked-module state across test
 * files in one run, so every file mocking "obsidian" must expose the same
 * superset of exports: whichever factory resolves first serves all files.
 * Side channels (e.g. Notice messages) go through globals read dynamically
 * so they work no matter which file's factory won the cache.
 */

declare global {
	var __dataEditorNotices: string[] | undefined;
}

export function createObsidianMock() {
	return {
		FileView: class FileView {
			leaf: unknown;
			app: unknown;
			file: unknown = null;
			contentEl = {
				empty: () => undefined,
				addClasses: () => undefined,
			};
			constructor(leaf: unknown) {
				this.leaf = leaf;
				this.app = (leaf as { app: unknown }).app;
			}
			register(fn: () => void): () => void {
				return fn;
			}
			registerEvent(ref: unknown): unknown {
				return ref;
			}
		},
		Notice: class Notice {
			constructor(message: string) {
				globalThis.__dataEditorNotices?.push(message);
			}
		},
		TFile: class TFile {},
		WorkspaceLeaf: class WorkspaceLeaf {},
		App: class App {},
		Plugin: class Plugin {},
		PluginSettingTab: class PluginSettingTab {},
		Setting: class Setting {},
		setIcon: () => undefined,
	};
}
