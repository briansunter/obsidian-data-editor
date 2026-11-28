import type { NodeDiagnostic } from "../model/diagnostics";
import { pathToJsonPointer } from "../model/path";

interface DiagnosticsPanelProps {
	diagnostics: NodeDiagnostic[];
	onSelect: (diagnostic: NodeDiagnostic) => void;
}

export default function DiagnosticsPanel({ diagnostics, onSelect }: DiagnosticsPanelProps) {
	if (diagnostics.length === 0) return null;
	return (
		<div className="data-editor-diagnostics" role="list" aria-label="Diagnostics">
			{diagnostics.map((d) => {
				const content = (
					<>
						<span className="data-editor-diagnostic-severity">{d.severity}</span>
						<span className="data-editor-diagnostic-path">
							{d.path ? pathToJsonPointer(d.path) || "root" : ""}
						</span>
						<span className="data-editor-diagnostic-message">{d.message}</span>
					</>
				);
				return (
					<div key={d.id} role="listitem">
						{d.path || d.location ? (
							<button
								type="button"
								className={`data-editor-diagnostic data-editor-diagnostic-${d.severity}`}
								onClick={() => onSelect(d)}
							>
								{content}
							</button>
						) : (
							<div className={`data-editor-diagnostic data-editor-diagnostic-${d.severity}`}>
								{content}
							</div>
						)}
					</div>
				);
			})}
		</div>
	);
}
