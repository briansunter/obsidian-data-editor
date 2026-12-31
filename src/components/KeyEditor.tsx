import { useLayoutEffect, useRef, useState } from "react";

interface KeyEditorProps {
	name: string;
	onCommit: (draft: string) => void;
	onFinish: (returnFocus?: boolean) => void;
}

export default function KeyEditor({ name, onCommit, onFinish }: KeyEditorProps) {
	const [draft, setDraft] = useState(name);
	const input = useRef<HTMLInputElement>(null);
	const finished = useRef(false);
	useLayoutEffect(() => {
		input.current?.focus();
		input.current?.select();
	}, []);

	function finish(returnFocus: boolean, save: boolean) {
		// Removing a focused input can synchronously fire blur in Chromium.
		if (finished.current) return;
		finished.current = true;
		onFinish(returnFocus);
		if (save && draft !== name) onCommit(draft);
	}

	return (
		<input
			ref={input}
			className="data-editor-scalar-input"
			aria-label={`Edit key ${name}`}
			value={draft}
			onClick={(e) => e.stopPropagation()}
			onChange={(e) => setDraft(e.target.value)}
			onBlur={() => finish(false, true)}
			onKeyDown={(e) => {
				e.stopPropagation();
				if (e.nativeEvent.isComposing) return;
				if (e.key !== "Enter" && e.key !== "Escape") return;
				e.preventDefault();
				finish(true, e.key === "Enter");
			}}
		/>
	);
}
