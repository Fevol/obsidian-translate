import type { Vault } from "obsidian";

export const LOCALE_DIRECTORY = "translate-ui-locales/ja";
const DICTIONARY_FILE = /^([a-z0-9][a-z0-9-]*)\.json$/;
const MAX_DICTIONARY_BYTES = 512 * 1024;

export interface Label {
	source: string;
	ja: string;
}

export interface Dictionary {
	text: Map<string, string>;
	commands: Map<string, Label>;
	menu: Map<string, Map<string, string>>;
	description?: Label;
}

export function normalizeLabel(value: string): string {
	return value.trim().replace(/\s+/gu, " ");
}

function entries(value: unknown): [string, unknown][] {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected an object");
	return Object.entries(value);
}

function readText(value: unknown): string {
	if (typeof value !== "string" || !value.trim()) throw new Error("Expected a non-empty string");
	return value;
}

function readLabel(value: unknown): Label {
	const label = new Map(entries(value));
	return { source: normalizeLabel(readText(label.get("source"))), ja: readText(label.get("ja")) };
}

function readTextMap(value: unknown): Map<string, string> {
	return new Map(entries(value).map(([source, ja]) => [normalizeLabel(readText(source)), readText(ja)]));
}

export function parseDictionary(raw: string, id: string): Dictionary | undefined {
	const record = new Map(entries(JSON.parse(raw.replace(/^\uFEFF/u, ""))));
	if (record.get("schema") !== 1 || record.get("locale") !== "ja" || record.get("pluginId") !== id) {
		throw new Error("Dictionary identity does not match its file");
	}
	if (record.get("enabled") === false) return;
	return {
		text: readTextMap(record.get("text") ?? {}),
		commands: new Map(entries(record.get("commands") ?? {}).map(([key, value]) => [key, readLabel(value)])),
		menu: new Map(entries(record.get("menu") ?? {}).map(([key, value]) => [key, readTextMap(value)])),
		description: record.has("description") ? readLabel(record.get("description")) : undefined,
	};
}

export async function readDictionaries(vault: Pick<Vault, "adapter" | "configDir">) {
	const path = `${vault.configDir}/${LOCALE_DIRECTORY}`;
	const adapter = vault.adapter;
	const dictionaries = new Map<string, Dictionary>();
	let errors = 0;
	if (!await adapter.exists(path)) return { dictionaries, errors };
	for (const file of (await adapter.list(path)).files) {
		if (!file.startsWith(`${path}/`)) continue;
		const match = DICTIONARY_FILE.exec(file.slice(path.length + 1));
		if (!match) continue;
		try {
			const stat = await adapter.stat(file);
			if (stat?.type !== "file" || stat.size > MAX_DICTIONARY_BYTES) throw new Error("Invalid dictionary file");
			const dictionary = parseDictionary(await adapter.read(file), match[1]);
			if (dictionary) dictionaries.set(match[1], dictionary);
		} catch {
			errors++;
		}
	}
	return { dictionaries, errors };
}
