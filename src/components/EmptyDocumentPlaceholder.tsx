import type { StructuredValue, StructuredValueType } from "../model/operations";

interface EmptyDocumentPlaceholderProps {
	formatLabel: string;
	onCreate: (type: StructuredValueType, value: StructuredValue) => void;
}

const CHOICES: Array<{ label: string; type: StructuredValueType; value: StructuredValue }> = [
	{ label: "Object {}", type: "object", value: {} },
	{ label: "Array []", type: "array", value: [] },
	{ label: "String", type: "string", value: "" },
	{ label: "Number", type: "number", value: 0 },
	{ label: "true", type: "boolean", value: true },
	{ label: "false", type: "boolean", value: false },
	{ label: "null", type: "null", value: null },
];

export default function EmptyDocumentPlaceholder({ formatLabel, onCreate }: EmptyDocumentPlaceholderProps) {
	return (
		<div className="data-editor-empty">
			<div className="data-editor-empty-card">
				<div className="data-editor-empty-title">Empty {formatLabel} document</div>
				<div className="data-editor-empty-subtitle">Start with:</div>
				<div className="data-editor-empty-choices">
					{CHOICES.map((c) => (
						<button key={c.label} type="button" onClick={() => onCreate(c.type, c.value)}>
							{c.label}
						</button>
					))}
				</div>
			</div>
		</div>
	);
}
