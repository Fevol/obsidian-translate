import { Modal } from "obsidian";
import { around } from "monkey-around";
import { get } from "svelte/store";
import type TranslatorPlugin from "../main";
import { settings } from "../stores";
import { COMMUNITY_BROWSER } from "./dom";
import { CommunityBrowserTranslation } from "./translation";

export function registerCommunityBrowserTranslation(plugin: TranslatorPlugin) {
	const translation = new CommunityBrowserTranslation(() => {
		const service = plugin.translator;
		return service?.id === get(settings).translation_service ? service : undefined;
	});
	let unhook: (() => void) | undefined;
	const openCatalogs = new Set<WeakRef<HTMLElement>>();

	function attach(root: HTMLElement) {
		try {
			translation.mount(root);
		} catch {
			// Modal internals can change independently of Translate.
			translation.unmount(root);
		}
	}

	function disable() {
		unhook?.();
		unhook = undefined;
		translation.dispose();
	}

	const unsubscribe = settings.subscribe((config) => {
		if (!config.community_browser_translation) {
			disable();
			return;
		}
		if (unhook) {
			translation.invalidate("Translate の設定変更に伴い、保存済みの訳を消去しました。");
			return;
		}
		// Obsidian also opens the catalog in standalone modal windows. They are not WorkspaceWindow instances.
		// The catalog has already been attached to its own document when Modal.open returns.
		unhook = around(Modal.prototype, {
			open: (original) => function(this: Modal, ...args: Parameters<Modal["open"]>) {
				const result = original.apply(this, args);
				if (this.app === plugin.app && this.modalEl.matches(COMMUNITY_BROWSER)) {
					for (const ref of openCatalogs) {
						const root = ref.deref();
						if (!root?.isConnected || root === this.modalEl) openCatalogs.delete(ref);
					}
					openCatalogs.add(new WeakRef(this.modalEl));
					attach(this.modalEl);
				}
				return result;
			},
			close: (original) => function(this: Modal, ...args: Parameters<Modal["close"]>) {
				if (this.app === plugin.app && this.modalEl.matches(COMMUNITY_BROWSER)) {
					translation.unmount(this.modalEl);
					for (const ref of openCatalogs) {
						if (ref.deref() === this.modalEl) openCatalogs.delete(ref);
					}
				}
				return original.apply(this, args);
			},
		});
		for (const ref of openCatalogs) {
			const root = ref.deref();
			if (root?.isConnected) attach(root);
			else openCatalogs.delete(ref);
		}
		const main = plugin.app.workspace.containerEl.ownerDocument.body;
		main?.querySelectorAll<HTMLElement>(`:scope > .modal-container > ${COMMUNITY_BROWSER}`).forEach(attach);
	});
	plugin.register(() => {
		unsubscribe();
		disable();
		openCatalogs.clear();
	});
}
