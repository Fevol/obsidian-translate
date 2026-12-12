import type { DummyTranslate } from "../handlers/dummy-translate";
import {
	CARD,
	catalogContext,
	COMMUNITY_BROWSER,
	CONTROLS,
	type Description,
	detailDescriptions,
	insertTranslation,
	OWN_ELEMENT,
	readDescription,
	sameContext,
	visibleDescriptions,
} from "./dom";
import { MAX_REQUESTS, MAX_SENT_CHARACTERS, splitDescription, TranslationCache } from "./limits";

type Translator = Pick<DummyTranslate, "valid" | "available_languages" | "byte_limit" | "translate">;

interface RenderedDescription extends Description {
	output: HTMLSpanElement;
	segments: number;
}

interface Catalog {
	root: HTMLElement;
	list: HTMLButtonElement;
	detail: HTMLButtonElement;
	toggle: HTMLButtonElement;
	cancel: HTMLButtonElement;
	status: HTMLElement;
	visible: boolean;
	rendered: Map<HTMLElement, RenderedDescription>;
	dispose: () => void;
}

interface Run {
	catalog: Catalog;
	context: ReturnType<typeof catalogContext>;
	abort: AbortController;
	pending: boolean;
	stopped?: string;
}

export class CommunityBrowserTranslation {
	private catalogs = new Map<HTMLElement, Catalog>();
	private cache = new TranslationCache();
	private run?: Run;

	constructor(private readonly currentTranslator: () => Translator | undefined) {}

	mount(root: HTMLElement) {
		if (!root.matches(COMMUNITY_BROWSER) || !root.isConnected || this.catalogs.has(root)) return;
		const controls = root.querySelector(CONTROLS);
		const doc = root.ownerDocument;
		const win = doc.defaultView;
		if (!controls || !win || !catalogContext(root).results) return;
		const listeners = new win.AbortController();

		const bar = doc.createElement("div");
		bar.className = "translate-community-controls";
		bar.dataset.translateCommunity = "controls";
		const actions = doc.createElement("div");
		actions.className = "translate-community-actions";
		bar.append(actions);
		const button = (label: string, handler: () => void) => {
			const element = doc.createElement("button");
			element.type = "button";
			element.textContent = label;
			element.addEventListener("click", handler, { signal: listeners.signal });
			actions.append(element);
			return element;
		};
		const list = button("表示中の一覧を翻訳", () => void this.start(catalog, "list"));
		const detail = button("説明を翻訳", () => void this.start(catalog, "detail"));
		const toggle = button("原文に戻す", () => {
			catalog.visible = !catalog.visible;
			for (const entry of catalog.rendered.values()) entry.output.hidden = !catalog.visible;
			this.refreshButtons();
		});
		const cancel = button("中止", () => this.stop(catalog, "翻訳を中止しました。"));
		button("保存済み訳を消去", () => {
			const message = "保存済みの訳を消去しました。";
			this.invalidate(message);
			if (this.run?.catalog !== catalog) catalog.status.textContent = message;
		});
		const status = doc.createElement("div");
		status.className = "translate-community-status";
		status.setAttribute("role", "status");
		bar.append(status);

		const change = (event: Event) => {
			const target = event.target as Element | null;
			if (target?.nodeType !== 1 || target.closest(OWN_ELEMENT)) return;
			if (event.type === "click" ? target.closest(`${CARD},.setting-page-back-button`) : target.closest(CONTROLS)) {
				this.stop(catalog, "表示内容が変わったため、翻訳を中止しました。");
			}
		};
		const leave = () => this.unmount(root);
		const observer = new win.MutationObserver(() => this.onChange(catalog));
		const catalog: Catalog = {
			root, list, detail, toggle, cancel, status, visible: true, rendered: new Map(),
			dispose() {
				observer.disconnect();
				listeners.abort();
				win.removeEventListener("pagehide", leave);
				root.removeEventListener("click", change, true);
				root.removeEventListener("input", change, true);
				root.removeEventListener("change", change, true);
				bar.remove();
			},
		};
		this.catalogs.set(root, catalog);
		controls.append(bar);
		observer.observe(root, {
			childList: true, subtree: true, characterData: true, attributes: true,
			attributeFilter: ["class", "style", "hidden", "aria-hidden"],
		});
		// The in-window dialog is wrapped in a modal-container. Popouts attach the modal itself to body.
		if (root.parentElement) observer.observe(root.parentElement, { childList: true });
		if (doc.body && doc.body !== root.parentElement) observer.observe(doc.body, { childList: true });
		win.addEventListener("pagehide", leave);
		root.addEventListener("click", change, true);
		root.addEventListener("input", change, true);
		root.addEventListener("change", change, true);
		this.refreshButtons();
	}

	unmount(root: HTMLElement) {
		const catalog = this.catalogs.get(root);
		if (!catalog) return;
		this.catalogs.delete(root);
		this.stop(catalog, "閲覧画面を閉じたため、翻訳を中止しました。");
		this.removeTranslations(catalog);
		catalog.dispose();
	}

	dispose() {
		for (const root of this.catalogs.keys()) this.unmount(root);
		this.cache.clear();
	}

	invalidate(message: string) {
		this.cache.clear();
		for (const catalog of this.catalogs.values()) {
			const hadTranslations = catalog.rendered.size > 0;
			this.removeTranslations(catalog);
			if (this.run?.catalog === catalog) this.stop(catalog, message);
			else if (hadTranslations) catalog.status.textContent = message;
		}
		this.refreshButtons();
	}

	private removeTranslations(catalog: Catalog) {
		for (const entry of catalog.rendered.values()) entry.output.remove();
		catalog.rendered.clear();
	}

	private onChange(catalog: Catalog) {
		if (!catalog.root.isConnected || !catalog.root.contains(catalog.status)) {
			this.unmount(catalog.root);
			return;
		}
		if (this.run?.catalog === catalog && !sameContext(this.run.context, catalog.root)) {
			this.stop(catalog, "表示内容が変わったため、翻訳を中止しました。");
		}
		for (const entry of catalog.rendered.values()) {
			if (!entry.output.isConnected || !catalog.root.contains(entry.anchor) ||
				readDescription(entry.anchor, entry.separateBlocks) !== entry.text) {
				entry.output.remove();
				catalog.rendered.delete(entry.anchor);
			}
		}
		this.refreshButtons();
	}

	private stop(catalog: Catalog, message: string) {
		const run = this.run;
		if (run?.catalog !== catalog || run.abort.signal.aborted) return;
		run.stopped = message;
		run.abort.abort();
		if (this.catalogs.has(catalog.root)) {
			catalog.status.textContent = message + (run.pending ? " 処理中の1件が終わるまで待機します。" : "");
		}
		this.refreshButtons();
	}

	private refreshButtons() {
		for (const catalog of this.catalogs.values()) {
			catalog.list.disabled = Boolean(this.run);
			catalog.detail.disabled = Boolean(this.run) || !catalogContext(catalog.root).detail;
			catalog.cancel.disabled = this.run?.catalog !== catalog || this.run.abort.signal.aborted;
			catalog.toggle.disabled = catalog.rendered.size === 0;
			const label = catalog.visible ? "原文に戻す" : "訳文を表示";
			if (catalog.toggle.textContent !== label) catalog.toggle.textContent = label;
		}
	}

	private isCurrent(run: Run, description: Description): boolean {
		const { catalog } = run;
		if (run.abort.signal.aborted) return false;
		if (!catalog.root.isConnected || !sameContext(run.context, catalog.root) ||
			!catalog.root.contains(description.anchor) ||
			readDescription(description.anchor, description.separateBlocks) !== description.text) {
			this.stop(catalog, "表示内容が変わったため、翻訳を中止しました。");
			return false;
		}
		return true;
	}

	private render(catalog: Catalog, description: Description, translation: string) {
		let entry = catalog.rendered.get(description.anchor);
		if (!entry) {
			const output = description.anchor.ownerDocument.createElement("span");
			output.className = "translate-community-translation";
			output.dataset.translateCommunity = "translation";
			output.lang = "ja";
			output.hidden = !catalog.visible;
			insertTranslation(description.anchor, output);
			entry = { ...description, output, segments: 0 };
			catalog.rendered.set(description.anchor, entry);
		}
		entry.output.appendChild(entry.output.ownerDocument.createTextNode((entry.segments ? "\n" : "") + translation));
		entry.segments++;
	}

	private async start(catalog: Catalog, mode: "list" | "detail") {
		if (this.run || this.catalogs.get(catalog.root) !== catalog || !catalog.root.isConnected) return;
		const context = catalogContext(catalog.root);
		const descriptions = mode === "list" ? visibleDescriptions(catalog.root, context.results) :
			detailDescriptions(context.detail, context.readme);
		if (!descriptions.length) {
			catalog.status.textContent = "表示中に翻訳できる説明文がありません。";
			return;
		}
		const service = this.currentTranslator();
		if (!service?.valid || !service.available_languages.includes("en") || !service.available_languages.includes("ja")) {
			catalog.status.textContent = "Translate の設定で英日翻訳に使えるサービスを準備してください。";
			return;
		}
		const run: Run = { catalog, context, abort: new AbortController(), pending: false };
		this.run = run;
		catalog.visible = true;
		for (const entry of catalog.rendered.values()) entry.output.hidden = false;
		this.refreshButtons();
		let requests = 0;
		let characters = 0;
		let finished = 0;
		catalog.status.textContent = "翻訳中…";
		try {
			for (const description of descriptions) {
				if (!this.isCurrent(run, description)) return;
				let existing = catalog.rendered.get(description.anchor);
				if (existing && (existing.text !== description.text || !existing.output.isConnected)) {
					existing.output.remove();
					catalog.rendered.delete(description.anchor);
					existing = undefined;
				}
				let skip = existing?.segments ?? 0;
				for (const part of splitDescription(description.text, service.byte_limit)) {
					if (skip > 0) {
						skip--;
						continue;
					}
					if (!this.isCurrent(run, description)) return;
					let translation = this.cache.get(part);
					if (translation === undefined) {
						if (requests >= MAX_REQUESTS || characters + part.length > MAX_SENT_CHARACTERS) {
							catalog.status.textContent = `未完了（${requests}回、${characters.toLocaleString("ja-JP")}文字を送信）。続きはもう一度翻訳を押してください。`;
							return;
						}
						requests++;
						characters += part.length;
						run.pending = true;
						const result = await service.translate(part, "en", "ja", {
							apply_glossary: false, single_request: true, signal: run.abort.signal,
						});
						run.pending = false;
						if (!this.isCurrent(run, description)) return;
						translation = typeof result.translation === "string" ? result.translation.trim() : "";
						if (result.status_code !== 200 || !translation) {
							catalog.status.textContent = "訳文を取得できなかったため停止しました。Translate のサービス設定を確認してください。";
							return;
						}
						this.cache.set(part, translation);
					}
					this.render(catalog, description, translation);
				}
				finished++;
			}
			const readmePending = mode === "detail" && !context.readme ? " README が表示されたら、説明の翻訳をもう一度押してください。" : "";
			catalog.status.textContent = `${finished}件の訳文を表示しました（新規送信 ${requests}回）。${readmePending}`;
		} catch (error: unknown) {
			if (!run.abort.signal.aborted) {
				catalog.status.textContent = error instanceof RangeError && !run.pending ?
					"サービスの入力上限に収まらない文字があるため停止しました。" :
					"翻訳中にエラーが発生したため停止しました。Translate のサービス設定を確認してください。";
			}
		} finally {
			if (run.stopped && this.catalogs.get(catalog.root) === catalog) catalog.status.textContent = run.stopped;
			this.run = undefined;
			this.refreshButtons();
		}
	}
}
