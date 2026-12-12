import { normalizeLabel } from "./dictionaries";

export type Lookup = (source: string, element: Element) => string | undefined;

interface Replacement {
	original: string;
	localized: string;
}

const LABEL_ATTRIBUTES = ["aria-label", "title", "placeholder", "data-tooltip", "label"] as const;
const LABEL_SELECTOR = LABEL_ATTRIBUTES.map(name => `[${name}]`).join(",");
const EXCLUDED = [
	"script", "style", "pre", "code", "svg", "textarea", "iframe", "object", "template",
	"[contenteditable]:not([contenteditable='false'])", ".cm-editor", ".markdown-source-view", ".markdown-reading-view",
	".markdown-embed", ".internal-embed", ".nav-file", ".suggestion-item", ".omnisearch-result",
].join(",");

export class LocalizedDom {
	private readonly texts = new Map<Text, Replacement>();
	private readonly attributes = new Map<Element, Map<string, Replacement>>();
	private readonly observer: MutationObserver;

	constructor(private readonly root: HTMLElement, private readonly lookup: Lookup) {
		this.observer = new root.ownerDocument.defaultView!.MutationObserver(() => this.refresh());
		this.refresh();
	}

	dispose() {
		this.observer.disconnect();
		for (const [node, label] of this.texts) {
			if (node.data === label.localized) node.data = label.original;
		}
		for (const [element, labels] of this.attributes) {
			for (const [name, label] of labels) {
				if (element.getAttribute(name) === label.localized) element.setAttribute(name, label.original);
			}
		}
		this.texts.clear();
		this.attributes.clear();
	}

	private replacement(value: string, element: Element, previous?: Replacement): Replacement | undefined {
		if (value === previous?.localized) return previous;
		const source = normalizeLabel(value);
		const label = source && this.lookup(source, element);
		if (!label || label === source) return;
		const localized = value.replace(/\S[\s\S]*\S|\S/u, () => label);
		return { original: value, localized };
	}

	private refresh() {
		this.observer.disconnect();
		try {
			for (const [node, label] of this.texts) {
				if (!this.root.contains(node)) {
					if (node.data === label.localized) node.data = label.original;
					this.texts.delete(node);
				}
			}
			for (const [element, labels] of this.attributes) {
				if (!this.root.contains(element)) {
					for (const [name, label] of labels) {
						if (element.getAttribute(name) === label.localized) element.setAttribute(name, label.original);
					}
					this.attributes.delete(element);
				}
			}
			const walker = this.root.ownerDocument.createTreeWalker(this.root, 4 /* SHOW_TEXT */);
			for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
				const parent = node.parentElement;
				if (!parent || parent.closest(EXCLUDED) || parent.closest("option:not([value])")) continue;
				const label = this.replacement(node.data, parent, this.texts.get(node));
				if (label) {
					this.texts.set(node, label);
					if (node.data !== label.localized) node.data = label.localized;
				} else {
					this.texts.delete(node);
				}
			}
			for (const element of [this.root, ...Array.from(this.root.querySelectorAll(LABEL_SELECTOR))]) {
				if (element.closest(EXCLUDED)) continue;
				const previous = this.attributes.get(element);
				const labels = new Map<string, Replacement>();
				for (const name of LABEL_ATTRIBUTES) {
					const value = element.getAttribute(name);
					const label = value && this.replacement(value, element, previous?.get(name));
					if (!label) continue;
					labels.set(name, label);
					if (value !== label.localized) element.setAttribute(name, label.localized);
				}
				if (labels.size) this.attributes.set(element, labels);
				else this.attributes.delete(element);
			}
		} finally {
			this.observer.observe(this.root, {
				childList: true, subtree: true, characterData: true, attributes: true,
				attributeFilter: [...LABEL_ATTRIBUTES],
			});
		}
	}
}
