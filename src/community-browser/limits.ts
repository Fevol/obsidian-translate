export const MAX_REQUESTS = 20;
export const MAX_SENT_CHARACTERS = 12_000;
export const MAX_SEGMENT_BYTES = 2_000;
export const MAX_CACHE_ENTRIES = 256;
export const MAX_CACHE_CHARACTERS = 500_000;

export function* splitDescription(source: string, providerByteLimit: number): Generator<string> {
	const limit = Math.min(MAX_SEGMENT_BYTES, providerByteLimit);
	if (!Number.isFinite(limit) || limit < 1) throw new RangeError("The service has an invalid byte limit");
	let start = 0;
	while (start < source.length) {
		let end = start;
		let bytes = 0;
		let lastSpace = -1;
		while (end < source.length) {
			const point = source.codePointAt(end)!;
			const width = point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
			if (bytes + width > limit) break;
			if (point === 32) lastSpace = end;
			bytes += width;
			end += point > 0xffff ? 2 : 1;
		}
		if (end === start) throw new RangeError("The service byte limit is too small for the next character");
		if (end < source.length && lastSpace > start + (end - start) / 2) end = lastSpace;
		const part = source.slice(start, end).trim();
		if (part) yield part;
		start = end;
		while (source[start] === " ") start++;
	}
}

export class TranslationCache {
	private entries = new Map<string, string>();
	private characters = 0;

	get(source: string): string | undefined {
		const translation = this.entries.get(source);
		if (translation !== undefined) {
			this.entries.delete(source);
			this.entries.set(source, translation);
		}
		return translation;
	}

	set(source: string, translation: string) {
		const size = source.length + translation.length;
		if (!translation.trim() || size > MAX_CACHE_CHARACTERS) return;
		const previous = this.entries.get(source);
		if (previous !== undefined) {
			this.characters -= source.length + previous.length;
			this.entries.delete(source);
		}
		this.entries.set(source, translation);
		this.characters += size;
		while (this.entries.size > MAX_CACHE_ENTRIES || this.characters > MAX_CACHE_CHARACTERS) {
			const oldest = this.entries.keys().next().value!;
			this.characters -= oldest.length + this.entries.get(oldest)!.length;
			this.entries.delete(oldest);
		}
	}

	clear() {
		this.entries.clear();
		this.characters = 0;
	}
}
