export const COMMUNITY_BROWSER = ".modal.mod-community-modal.mod-community-plugin";
export const CONTROLS = ".community-modal-controls";
export const RESULTS = ".community-modal-search-results";
export const SEARCH = ".community-modal-search input";
export const CARD = ".community-item";
export const OWN_ELEMENT = "[data-translate-community]";

const BLOCKS = "h1,h2,h3,h4,h5,h6,p,li,th,td,dt,dd,caption,blockquote,summary,div,section,article";
const EXCLUDED = [
	"pre", "code", "kbd", "samp", "form", "input", "textarea", "select", "button", "[contenteditable]",
	"script", "style", "template", "iframe", "object", "embed", "img", "svg", "audio", "video", "canvas",
	".internal-embed", ".external-embed", ".markdown-embed", "[hidden]", "[aria-hidden='true']", OWN_ELEMENT,
].join(",");

export interface Description {
	anchor: HTMLElement;
	text: string;
	separateBlocks: boolean;
}

export function readDescription(anchor: HTMLElement, separateBlocks: boolean): string {
	if (anchor.closest(EXCLUDED)) return "";
	const parts: string[] = [];
	function visit(element: Element) {
		for (const node of Array.from(element.childNodes)) {
			if (node.nodeType === 3) {
				parts.push(node.nodeValue ?? "");
			} else if (node.nodeType === 1) {
				const child = node as Element;
				if (child.matches(OWN_ELEMENT)) continue;
				if (child.matches(`br,${EXCLUDED}`) || (separateBlocks && child.matches(BLOCKS))) parts.push(" ");
				else visit(child);
			}
		}
	}
	visit(anchor);
	return parts.join("").replace(/\s+/gu, " ").trim();
}

export function catalogContext(root: HTMLElement) {
	const detail = root.querySelector<HTMLElement>(".community-modal-details .community-modal-info");
	return {
		search: root.querySelector<HTMLInputElement>(SEARCH)?.value ?? "",
		results: root.querySelector<HTMLElement>(RESULTS),
		selected: root.querySelector(`${CARD}.is-selected`),
		detail,
		readme: detail?.querySelector<HTMLElement>(".community-modal-readme") ?? null,
	};
}

export function sameContext(before: ReturnType<typeof catalogContext>, root: HTMLElement): boolean {
	const after = catalogContext(root);
	return after.search === before.search && after.results === before.results && after.selected === before.selected &&
		after.detail === before.detail && after.readme === before.readme;
}

function cardVisible(card: HTMLElement, root: HTMLElement): boolean {
	const win = card.ownerDocument.defaultView;
	if (!win || !card.isConnected || card.closest("[hidden],[aria-hidden='true']")) return false;
	const rect = card.getBoundingClientRect();
	let left = Math.max(rect.left, 0);
	let right = Math.min(rect.right, win.innerWidth);
	let top = Math.max(rect.top, 0);
	let bottom = Math.min(rect.bottom, win.innerHeight);
	for (let parent: HTMLElement | null = card; parent && parent !== root.parentElement; parent = parent.parentElement) {
		const style = win.getComputedStyle(parent);
		if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
		if (parent === card) continue;
		const bounds = parent.getBoundingClientRect();
		if (/^(auto|scroll|hidden|clip)$/.test(style.overflowX || style.overflow)) {
			left = Math.max(left, bounds.left);
			right = Math.min(right, bounds.right);
		}
		if (/^(auto|scroll|hidden|clip)$/.test(style.overflowY || style.overflow) ||
			parent.matches(".community-modal-search-results-wrapper")) {
			top = Math.max(top, bounds.top);
			bottom = Math.min(bottom, bounds.bottom);
		}
	}
	return left < right && top < bottom;
}

export function visibleDescriptions(root: HTMLElement, results: HTMLElement | null): Description[] {
	const descriptions: Description[] = [];
	if (!results) return descriptions;
	// Obsidian keeps thousands of empty cards in its lazy-rendered results grid.
	for (const anchor of Array.from(results.querySelectorAll<HTMLElement>(".community-item-desc"))) {
		const card = anchor.closest<HTMLElement>(CARD);
		if (!card || !cardVisible(card, root)) continue;
		const text = readDescription(anchor, false);
		if (text) descriptions.push({ anchor, text, separateBlocks: false });
	}
	return descriptions;
}

export function detailDescriptions(detail: HTMLElement | null, readme: HTMLElement | null): Description[] {
	const descriptions: Description[] = [];
	const short = detail?.querySelector<HTMLElement>(".community-modal-info-desc");
	if (short) {
		const text = readDescription(short, false);
		if (text) descriptions.push({ anchor: short, text, separateBlocks: false });
	}
	if (readme) {
		const blocks = [readme, ...Array.from(readme.querySelectorAll<HTMLElement>(BLOCKS))];
		for (const anchor of blocks) {
			const text = readDescription(anchor, true);
			if (text) descriptions.push({ anchor, text, separateBlocks: true });
		}
	}
	return descriptions;
}

export function insertTranslation(anchor: HTMLElement, output: HTMLElement) {
	// Lists and tables keep their original child structure and numbering.
	if (anchor.matches("li,th,td,dt,dd,caption,summary,.community-modal-readme")) anchor.append(output);
	else anchor.after(output);
}
