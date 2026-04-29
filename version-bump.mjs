const targetVersion = process.env.npm_package_version;

const manifest = await Bun.file("manifest.json").json();
const { minAppVersion } = manifest;
manifest.version = targetVersion;
await Bun.write("manifest.json", JSON.stringify(manifest, null, "\t"));

const versions = await Bun.file("versions.json").json();
if (!Object.values(versions).includes(minAppVersion)) {
	versions[targetVersion] = minAppVersion;
	await Bun.write("versions.json", JSON.stringify(versions, null, "\t"));
}
