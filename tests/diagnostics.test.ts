import { describe, expect, test } from "bun:test";
import { createDiagnostic } from "../src/model/diagnostics";

describe("createDiagnostic", () => {
	test("assigns an id and forwards fields", () => {
		const diag = createDiagnostic({ severity: "error", source: "parser", message: "boom" });
		expect(diag.id).toMatch(/^diag-\d+$/);
		expect(diag.severity).toBe("error");
		expect(diag.source).toBe("parser");
		expect(diag.message).toBe("boom");
	});

	test("ids are unique across successive calls", () => {
		const a = createDiagnostic({ severity: "info", source: "schema", message: "a" });
		const b = createDiagnostic({ severity: "info", source: "schema", message: "b" });
		expect(a.id).not.toBe(b.id);
	});

	test("preserves optional path and location", () => {
		const diag = createDiagnostic({
			severity: "warning",
			source: "semantic",
			message: "x",
			path: { format: "json", segments: [{ type: "key", key: "x" }] },
			location: { line: 1, column: 2, offset: 3 },
		});
		expect(diag.path?.segments).toEqual([{ type: "key", key: "x" }]);
		expect(diag.location).toEqual({ line: 1, column: 2, offset: 3 });
	});
});
