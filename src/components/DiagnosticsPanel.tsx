import type { NodeDiagnostic } from "../model/diagnostics";
import { pathToJsonPointer } from "../model/path";

interface DiagnosticsPanelProps {
	diagnostics: NodeDiagnostic[];
	onSelect: (diagnostic: NodeDiagnostic) => void;
}

export default function DiagnosticsPanel({ diagnostics, onSelect }: DiagnosticsPanelProps) {
	if (diagnostics.length === 0) return null;
	return (
		<div className="data-editor-diagnostics" role="list">
			{diagnostics.map((d) => (
				<button
					key={d.id}
					type="button"
					role="listitem"
					className={`data-editor-diagnostic data-editor-diagnostic-${d.severity}`}
					onClick={() => onSelect(d)}
				>
					<span className="data-editor-diagnostic-severity">{d.severity}</span>
					<span className="data-editor-diagnostic-path">
						{d.path ? pathToJsonPointer(d.path) || "/" : "·"}
					</span>
					<span className="data-editor-diagnostic-message">{d.message}</span>
				</button>
			))}
		</div>
	);
}
