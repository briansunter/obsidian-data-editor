const SEMVER_IDENTIFIER = "(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)";
const SEMVER_PATTERN = new RegExp(
	`^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-${SEMVER_IDENTIFIER}(?:\\.${SEMVER_IDENTIFIER})*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`,
);

/** @typedef {Record<string, unknown>} JsonObject */

/**
 * Return whether a value is a complete Semantic Version (SemVer 2.0) string.
 *
 * This intentionally stays dependency-free because this file runs during the
 * package-manager version lifecycle, before any plugin code is bundled.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidSemVer(value) {
	return typeof value === "string" && SEMVER_PATTERN.test(value);
}

/**
 * Validate the version supplied by the package-manager lifecycle.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function validateTargetVersion(value) {
	if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) {
		throw new Error(
			"Target version is missing. Set npm_package_version to a valid SemVer before running version-bump.mjs.",
		);
	}

	if (typeof value !== "string") {
		throw new Error(`Invalid target version "${String(value)}". Expected a SemVer such as 1.2.3.`);
	}

	const targetVersion = value;
	if (!isValidSemVer(targetVersion)) {
		throw new Error(`Invalid target version "${value}". Expected a SemVer such as 1.2.3.`);
	}

	return targetVersion;
}

/**
 * Build the next manifest and versions documents without mutating either input.
 *
 * @param {unknown} manifestInput
 * @param {unknown} versionsInput
 * @param {unknown} targetVersionInput
 * @returns {{ manifest: JsonObject, versions: JsonObject }}
 */
export function updateVersionDocuments(manifestInput, versionsInput, targetVersionInput) {
	const targetVersion = validateTargetVersion(targetVersionInput);
	if (!manifestInput || typeof manifestInput !== "object" || Array.isArray(manifestInput)) {
		throw new Error("manifest.json must contain a JSON object.");
	}
	if (!versionsInput || typeof versionsInput !== "object" || Array.isArray(versionsInput)) {
		throw new Error("versions.json must contain a JSON object.");
	}
	const manifest = /** @type {JsonObject} */ (manifestInput);
	const versions = /** @type {JsonObject} */ (versionsInput);
	if (typeof manifest.minAppVersion !== "string" || manifest.minAppVersion.trim() === "") {
		throw new Error("manifest.json minAppVersion is missing or invalid.");
	}

	return {
		manifest: { ...manifest, version: targetVersion },
		versions: { ...versions, [targetVersion]: manifest.minAppVersion },
	};
}

async function main() {
	const targetVersion = validateTargetVersion(process.env.npm_package_version);
	const manifest = await Bun.file("manifest.json").json();
	const versions = await Bun.file("versions.json").json();
	const next = updateVersionDocuments(manifest, versions, targetVersion);

	await Bun.write("manifest.json", `${JSON.stringify(next.manifest, null, "\t")}\n`);
	await Bun.write("versions.json", `${JSON.stringify(next.versions, null, "\t")}\n`);
}

if (import.meta.main) {
	try {
		await main();
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exitCode = 1;
	}
}
