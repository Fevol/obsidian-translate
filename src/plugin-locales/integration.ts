import { type App, type Command, type Events, type Menu, Modal, Notice, type Plugin, type SettingTab } from "obsidian";
import { around } from "monkey-around";
import { type Dictionary, type Label, normalizeLabel, readDictionaries } from "./dictionaries";
import { LocalizedDom, type Lookup } from "./localized-dom";

const INSTALLED = "community-plugins";
const TAG_WRANGLER = "tag-wrangler";
const VIEW_OWNERS = new Map([
	["calendar", "calendar"],
	["recent-files", "recent-files-obsidian"],
	["style-settings", "obsidian-style-settings"],
	["translator-view", "translate"],
]);
const MODAL_OWNERS: [string, string][] = [
	[".mod-importer", "obsidian-importer"],
	[".omnisearch-modal", "omnisearch"],
];

type SettingsHost = App["setting"] & {
	activeTab?: SettingTab;
	getCurrentPageEl?: () => HTMLElement;
	openPage?: (...args: unknown[]) => void;
	closePage?: (...args: unknown[]) => void;
};

class PluginLocales {
	private dictionaries = new Map<string, Dictionary>();
	private readonly roots = new Map<HTMLElement, { id: string; dom: LocalizedDom }>();
	private readonly modalRoots = new Map<HTMLElement, string>();
	private readonly commandNames = new Map<Command, Label>();
	private readonly tagMenus = new WeakMap<Menu, string>();
	private stopHooks: (() => void)[] = [];
	private retiring = false;
	private revision = 0;

	constructor(private readonly app: App) {}

	async reload(report: boolean) {
		if (this.retiring) return;
		const revision = ++this.revision;
		try {
			const { dictionaries, errors } = await readDictionaries(this.app.vault);
			if (this.retiring || this.revision !== revision) return;
			this.restore();
			this.dictionaries = dictionaries;
			if (dictionaries.size > 0) {
				if (!this.stopHooks.length) this.installHooks();
				this.app.commands.listCommands().forEach(command => this.localizeCommand(command));
				this.updateRoots();
			} else {
				this.unhook();
			}
			if (report) new Notice(`日本語辞書を${dictionaries.size}件読み込みました。${errors ? ` 読み込めなかった辞書は${errors}件です。` : ""}`);
		} catch {
			if (report && !this.retiring && this.revision === revision) new Notice("日本語辞書フォルダーを読み込めませんでした。");
		}
	}

	dispose() {
		this.retiring = true;
		this.unhook();
		this.restore();
		this.dictionaries.clear();
	}

	private restore() {
		for (const { dom } of this.roots.values()) dom.dispose();
		this.roots.clear();
		for (const [command, label] of this.commandNames) {
			if (command.name === label.ja) command.name = label.source;
		}
		this.commandNames.clear();
	}

	private unhook() {
		for (const stop of this.stopHooks) stop();
		this.stopHooks = [];
		this.modalRoots.clear();
	}

	private localizeCommand(command: Command) {
		const separator = command.id.indexOf(":");
		if (separator < 0) return;
		const patch = this.dictionaries.get(command.id.slice(0, separator))?.commands.get(command.id.slice(separator + 1));
		if (!patch || normalizeLabel(command.name) !== patch.source) return;
		this.commandNames.set(command, { source: command.name, ja: patch.ja });
		command.name = patch.ja;
	}

	private localizeTagMenu(menu: Menu) {
		const tag = this.tagMenus.get(menu);
		const sectionLabels = this.dictionaries.get(TAG_WRANGLER)?.menu;
		if (!tag || !sectionLabels?.size || !Array.isArray(menu.items)) return;
		for (const item of menu.items) {
			const labels = sectionLabels.get(item.section);
			const title = (item.titleEl as unknown as HTMLElement)?.textContent;
			if (!labels || !title) continue;
			const tagText = `#${tag}`;
			const key = normalizeLabel(title).replace(tagText, "{tag}");
			const translation = labels.get(key);
			if (translation) item.setTitle(translation.replaceAll("{tag}", () => tagText));
		}
	}

	private updateRoots() {
		if (this.retiring || !this.dictionaries.size) return;
		const next = new Map<HTMLElement, string>();
		const host: SettingsHost = this.app.setting;
		const tab = host?.activeTab;
		if (tab && (tab.id === INSTALLED || host.pluginTabs?.includes(tab))) {
			const root = host.getCurrentPageEl?.() ?? tab.containerEl;
			if (root?.isConnected && (tab.id === INSTALLED || this.dictionaries.has(tab.id))) next.set(root, tab.id);
		}
		this.app.workspace.iterateAllLeaves(leaf => {
			const owner = VIEW_OWNERS.get(leaf.view.getViewType());
			const root = leaf.view.containerEl;
			if (owner && root?.isConnected && this.dictionaries.get(owner)?.text.size) next.set(root, owner);
		});
		for (const [root, owner] of this.modalRoots) {
			if (!root.isConnected) this.modalRoots.delete(root);
			else if (this.dictionaries.get(owner)?.text.size) next.set(root, owner);
		}
		for (const [root, state] of this.roots) {
			if (next.get(root) === state.id) continue;
			state.dom.dispose();
			this.roots.delete(root);
		}
		for (const [root, id] of next) {
			if (this.roots.has(root) || !root.ownerDocument.defaultView) continue;
			const lookup: Lookup = id === INSTALLED ? (source, element) => {
				if (!element.closest(".setting-item-description")) return;
				const owner = element.closest<HTMLElement>(".setting-item[data-plugin-id]")?.dataset.pluginId;
				const description = owner && this.dictionaries.get(owner)?.description;
				return description && description.source === source ? description.ja : undefined;
			} : source => this.dictionaries.get(id)?.text.get(source);
			this.roots.set(root, { id, dom: new LocalizedDom(root, lookup) });
		}
	}

	private installHooks() {
		const self = this;
		const host: SettingsHost = this.app.setting;
		// This settings host also owns pages detached into separate settings windows.
		const refresh = <Args extends unknown[], Result>(original?: (...args: Args) => Result) => function(this: SettingsHost, ...args: Args) {
			const result = original?.apply(this, args);
			self.updateRoots();
			return result;
		};
		if (typeof host?.openTab === "function") {
			this.stopHooks.push(around(host, {
				open: refresh, close: refresh, openTab: refresh,
				...(host.openPage ? { openPage: refresh } : {}),
				...(host.closePage ? { closePage: refresh } : {}),
			}));
		}
		this.stopHooks.push(around(this.app.commands, {
			addCommand: original => function(this: App["commands"], command) {
				const result = original.call(this, command);
				self.localizeCommand(this.findCommand(command.id) ?? command);
				return result;
			},
			removeCommand: original => function(this: App["commands"], id) {
				const command = self.app.commands.findCommand(id);
				if (command) self.commandNames.delete(command);
				return original.call(this, id);
			},
		}));
		this.stopHooks.push(around(Modal.prototype, {
			open: original => function(this: Modal, ...args) {
				const result = original.apply(this, args);
				if (this.app === self.app) {
					const owner = MODAL_OWNERS.find(([selector]) => this.modalEl.matches(selector));
					if (owner) {
						self.modalRoots.set(this.modalEl, owner[1]);
						self.updateRoots();
					}
				}
				return result;
			},
			close: original => function(this: Modal, ...args) {
				if (self.modalRoots.delete(this.modalEl)) self.updateRoots();
				return original.apply(this, args);
			},
		}));
		const workspace = this.app.workspace;
		const tagEvent = (workspace as Events).on("tag-wrangler:contextmenu", (menu: Menu, tag: string) => {
			if (!menu || typeof tag !== "string" || !this.dictionaries.get(TAG_WRANGLER)?.menu.size) return;
			this.tagMenus.set(menu, tag);
			this.localizeTagMenu(menu);
			if (typeof menu.showAtPosition !== "function") return;
			// Tag Wrangler adds the hierarchy actions after emitting the event.
			const unhook = around(menu, {
				showAtPosition: original => function(this: Menu, ...args) {
					unhook();
					self.localizeTagMenu(this);
					return original.apply(this, args);
				},
			});
			queueMicrotask(unhook);
		});
		const layoutEvent = workspace.on("layout-change", () => this.updateRoots());
		const closeEvent = workspace.on("window-close", () => queueMicrotask(() => this.updateRoots()));
		this.stopHooks.push(() => {
			workspace.offref(tagEvent);
			workspace.offref(layoutEvent);
			workspace.offref(closeEvent);
		});
	}
}

export function registerPluginLocales(plugin: Plugin) {
	const locales = new PluginLocales(plugin.app);
	plugin.register(() => locales.dispose());
	plugin.addCommand({
		id: "reload-plugin-locales",
		name: "プラグインの日本語辞書を再読み込み",
		callback: () => void locales.reload(true),
	});
	plugin.app.workspace.onLayoutReady(() => void locales.reload(false));
}
