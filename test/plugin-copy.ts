// The plugin as a test server loads it.

import { chmod, cp, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { executableName } from "../own-process.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/**
 * The plugin's files in a folder of their own, without its `node_modules` (Pi Roam's own plugins lie there: a plugin
 * never holds another). Under the home's cache, not `/tmp`, whose many entries slow every build under it.
 */
export async function pluginCopy(): Promise<string> {
	const parent = join(homedir(), ".cache", "pi-roam-voice-enhanced-test");
	await mkdir(parent, { recursive: true });
	const copy = await mkdtemp(join(parent, "plugin-"));
	for (const name of await readdir(ROOT))
		if ((/\.(ts|tsx|css|json|md)$/.test(name) && name !== "package-lock.json") || name === "voice")
			await cp(join(ROOT, name), join(copy, name), { recursive: true });
	return copy;
}

/** Puts a stand-in of this system's speech server into the plugin's copy: `fake-pi-speech.mjs`, run by this Node. */
export async function withFakeServer(copy: string): Promise<string> {
	const file = join(copy, "bin", executableName()!);
	await mkdir(join(copy, "bin"), { recursive: true });
	const script = await readFile(join(ROOT, "test", "fake-pi-speech.mjs"), "utf8");
	await writeFile(file, `#!${process.execPath}\n${script}`);
	await chmod(file, 0o755);
	return file;
}
