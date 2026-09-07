/**
 * Native undo/redo bridge for the source editor, kept free of editor
 * imports so it stays unit-testable without a DOM or component harness.
 *
 * CodeMirror's history extension owns a beforeinput handler for
 * historyUndo/historyRedo. With that extension removed in favor of the
 * single session-owned stack, browser/host native undo events must be
 * routed to the same application callbacks the Mod-Z keymap uses.
 *
 * Returns true when the event was a history event (caller must
 * preventDefault and mark it handled).
 */
export function routeNativeHistoryInput(
	inputType: string | undefined,
	onUndo: () => void,
	onRedo: () => void,
): boolean {
	if (inputType === "historyUndo") {
		onUndo();
		return true;
	}
	if (inputType === "historyRedo") {
		onRedo();
		return true;
	}
	return false;
}
