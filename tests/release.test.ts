import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	updateVersionDocuments,
	validateTargetVersion,
} from "../version-bump.mjs";
import {
	assertReleaseMetadata,
	validateBuildOutput,
	validateReleaseFiles,
	validateReleaseMetadata,
} from "../scripts/validate-release";

describe("version bump", () => {
	test("records every target version even when its minimum app version repeats", () => {
		const manifest = { version: "1.0.0", minAppVersion: "0.15.0" };
		const versions = { "1.0.0": "0.15.0" };

		const result = updateVersionDocuments(manifest, versions, "1.1.0");

		expect(result.manifest).toEqual({ version: "1.1.0", minAppVersion: "0.15.0" });
		expect(result.versions).toEqual({ "1.0.0": "0.15.0", "1.1.0": "0.15.0" });
		expect(manifest.version).toBe("1.0.0");
		expect(versions).toEqual({ "1.0.0": "0.15.0" });
	});

	test("updates an existing target version entry", () => {
		const result = updateVersionDocuments(
			{ version: "1.0.0", minAppVersion: "0.15.0" },
			{ "1.1.0": "0.14.0" },
			"1.1.0",
		);

		expect(result.versions).toEqual({ "1.1.0": "0.15.0" });
	});

	test("rejects a missing target version", () => {
		expect(() => validateTargetVersion(undefined)).toThrow("Target version is missing");
		expect(() => validateTargetVersion("  ")).toThrow("Target version is missing");
	});

	test("rejects an invalid target version", () => {
		expect(() => validateTargetVersion("release-next")).toThrow("Invalid target version");
		expect(() => validateTargetVersion(" 1.1.0")).toThrow("Invalid target version");
	});

	test("a malformed minimum app version fails before either version file is written", () => {
		const root = mkdtempSync(join(tmpdir(), "data-editor-version-bump-"));
		const manifest = join(root, "manifest.json");
		const versions = join(root, "versions.json");
		const beforeManifest = '{"version":"1.0.0","minAppVersion":"1.13"}';
		const beforeVersions = '{"1.0.0":"0.15.0"}';
		try {
			writeFileSync(manifest, beforeManifest);
			writeFileSync(versions, beforeVersions);
			const result = Bun.spawnSync([process.execPath, resolve(import.meta.dir, "../version-bump.mjs")], {
				cwd: root,
				env: { ...process.env, npm_package_version: "1.1.0" },
			});
			expect(result.exitCode).toBe(1);
			expect(result.stderr.toString()).toContain("minAppVersion");
			expect(readFileSync(manifest, "utf8")).toBe(beforeManifest);
			expect(readFileSync(versions, "utf8")).toBe(beforeVersions);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("release metadata", () => {
	test("repository release files agree", () => {
		expect(() => validateReleaseFiles(process.cwd(), { requireBuildOutput: false })).not.toThrow();
	});

	const packageJson = {
		name: "obsidian-data-editor",
		version: "1.0.0",
	};
	const manifest = {
		id: "data-editor",
		name: "Data Editor",
		version: "1.0.0",
		minAppVersion: "0.15.0",
		description: "Edit JSON and YAML files in a visual tree editor.",
		isDesktopOnly: false,
	};
	const versions = { "1.0.0": "0.15.0" };

	test("accepts matching package, manifest, and versions metadata", () => {
		expect(validateReleaseMetadata(packageJson, manifest, versions)).toEqual([]);
	});

	test("reports version mismatches and malformed manifest fields", () => {
		const errors = validateReleaseMetadata(
			{ ...packageJson, version: "1.1.0" },
			{ ...manifest, isDesktopOnly: "false" },
			versions,
		);

		expect(errors).toContain("package.json version (1.1.0) must match manifest.json version (1.0.0)");
		expect(errors).toContain("manifest.json isDesktopOnly must be a boolean");
	});

	test("rejects changing the released plugin id", () => {
		const errors = validateReleaseMetadata(packageJson, { ...manifest, id: "renamed-plugin" }, versions);
		expect(errors).toContain("manifest.json id must remain data-editor");
	});

	test("throws a clear error when metadata is invalid", () => {
		expect(() => assertReleaseMetadata({ ...packageJson, version: "1.1.0" }, manifest, versions)).toThrow(
			"Release metadata validation failed",
		);
	});

	test("rejects missing, empty, and non-file build output", () => {
		const root = mkdtempSync(join(tmpdir(), "data-editor-release-"));
		const output = join(root, "main.js");

		try {
			expect(() => validateBuildOutput(output)).toThrow("is missing");
			writeFileSync(output, "");
			expect(() => validateBuildOutput(output)).toThrow("must not be empty");
			rmSync(output);
			mkdirSync(output);
			expect(() => validateBuildOutput(output)).toThrow("must be a regular file");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("rejects a non-plugin file masquerading as main.js", () => {
		const root = mkdtempSync(join(tmpdir(), "data-editor-release-"));
		const output = join(root, "main.js");
		try {
			writeFileSync(output, '{"name":"not a plugin bundle"}');
			expect(() => validateBuildOutput(output)).toThrow("not the expected bundled plugin");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
