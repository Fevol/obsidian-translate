import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = new URL("../../", import.meta.url);
const output = new URL("dist/translate-plugin-locales/", root);
await mkdir(output, { recursive: true });

async function copyText(source, name) {
	const content = await readFile(new URL(source, root), "utf8");
	await writeFile(new URL(name, output), content.replace(/\r\n/g, "\n"));
}

await Promise.all([
	build({
		absWorkingDir: fileURLToPath(root),
		entryPoints: ["src/plugin-locales/main.ts"],
		outfile: fileURLToPath(new URL("main.js", output)),
		bundle: true,
		format: "cjs",
		target: "es2022",
		external: ["obsidian"],
		minify: true,
		legalComments: "eof",
	}),
	copyText("src/plugin-locales/manifest.json", "manifest.json"),
	copyText("LICENSE", "LICENSE"),
]);

const sums = await Promise.all(["LICENSE", "main.js", "manifest.json"].map(async name => {
	const content = await readFile(new URL(name, output));
	return `${createHash("sha256").update(content).digest("hex")}  ${name}`;
}));
await writeFile(new URL("SHA256SUMS", output), sums.join("\n") + "\n");
