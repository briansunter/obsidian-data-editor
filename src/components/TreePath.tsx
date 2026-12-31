import { useEffect, useRef, useState } from "react";
import { pathToCanonicalId, pathToJsonPointer, ROOT_ID, type DataPath } from "../model/path";
import { Icon } from "./Icon";

interface TreePathProps {
	path: DataPath;
	onNavigate: (id: string) => void;
}

export default function TreePath({ path, onNavigate }: TreePathProps) {
	const scroller = useRef<HTMLDivElement>(null);
	const pointer = pathToJsonPointer(path);
	useEffect(() => {
		const el = scroller.current;
		if (el) el.scrollLeft = el.scrollWidth;
	}, [pointer]);

	return (
		<nav className="data-editor-path" aria-label="Tree path">
			<div ref={scroller} className="data-editor-crumbs" title={pointer || "Root"}>
				<button type="button" onClick={() => onNavigate(ROOT_ID)}>Root</button>
				{path.segments.map((segment, i) => {
					const label = segment.type === "key" ? segment.key || '""' : `[${segment.index}]`;
					return (
						<span key={i}>
							<span aria-hidden="true">/</span>
							<button type="button" title={label}
								onClick={() => onNavigate(pathToCanonicalId({ format: path.format, segments: path.segments.slice(0, i + 1) }))}>
								{label}
							</button>
						</span>
					);
				})}
			</div>
			{pointer ? <CopyPath key={pointer} pointer={pointer} /> : <span>Select a row to edit</span>}
		</nav>
	);
}

function CopyPath({ pointer }: { pointer: string }) {
	const [state, setState] = useState<"idle" | "copied" | "manual">("idle");
	useEffect(() => {
		if (state !== "copied") return;
		const timer = window.setTimeout(() => setState("idle"), 1800);
		return () => window.clearTimeout(timer);
	}, [state]);

	async function copy() {
		try {
			await navigator.clipboard.writeText(pointer);
			setState("copied");
		} catch {
			setState("manual");
		}
	}

	if (state === "manual") {
		return (
			<label className="data-editor-manual-copy">
				Copy manually
				<textarea readOnly rows={1} value={pointer} aria-label="JSON Pointer" autoFocus
					onFocus={(event) => event.currentTarget.select()} onBlur={() => setState("idle")} />
			</label>
		);
	}

	return (
		<button type="button" className="data-editor-copy-path" title="Copy path as JSON Pointer" onClick={() => void copy()}>
			<Icon name={state === "copied" ? "check" : "copy"} />
			<span aria-live="polite">{state === "copied" ? "Copied" : "Copy path"}</span>
		</button>
	);
}
