import { requestUrl } from "obsidian";
import { ALL_TRANSLATOR_LANGUAGES, DEFAULT_OPENAI_MODEL } from "../constants";
import { DummyTranslate } from "./dummy-translate";
import type {
	DetectionResult,
	LanguagesFetchResult,
	ServiceOptions,
	ServiceSettings,
	TranslationResult,
	ValidationResult,
} from "./types";

type RequestPurpose = "validate" | "detect" | "translate";

interface CompletionResult {
	status_code: number;
	content?: string;
	message?: string;
}

interface CompletionResponse {
	choices?: Array<{
		finish_reason?: string | null;
		message?: { content?: unknown; refusal?: unknown };
	}>;
}

const COMPLETION_LIMITS: Record<RequestPurpose, number> = {
	validate: 32,
	detect: 64,
	translate: 4096,
};

export class OpenaiTranslator extends DummyTranslate {
	#host?: string;
	#api_key?: string;
	id = "openai_translator";
	model = DEFAULT_OPENAI_MODEL;
	temperature = 0.3;

	// Other OpenAI-compatible hosts may still support requests without a key.
	requires_api_key = false;

	constructor(settings: ServiceSettings) {
		super();
		this.#api_key = settings.api_key;
		this.#host = settings.host;
		this.model = settings.model?.trim() ?? DEFAULT_OPENAI_MODEL;
	}

	update_settings(settings: ServiceSettings): void {
		this.#api_key = settings.api_key ?? this.#api_key;
		this.#host = settings.host ?? this.#host;
		// Updating only the key or host must not silently change the selected model.
		this.model = settings.model?.trim() ?? this.model ?? DEFAULT_OPENAI_MODEL;
	}

	/** One request only: never retry or switch model/host after an error. */
	async #complete(content: string, purpose: RequestPurpose): Promise<CompletionResult> {
		if (!this.#host?.trim())
			return { status_code: 400, message: "Host was not specified" };
		if (!this.model?.trim())
			return { status_code: 400, message: "Model was not specified" };

		let host: URL;
		let legacyHost: string;
		try {
			const value = this.#host.trim();
			const hasScheme = /^https?:\/\//i.test(value);
			host = new URL(hasScheme ? value : "https://" + value);
			// Upstream retained path prefixes only for hosts entered without a scheme.
			legacyHost = hasScheme ? host.origin : "https://" + value;
		} catch {
			return { status_code: 400, message: "Host URL is invalid" };
		}

		const luna = this.model === DEFAULT_OPENAI_MODEL;
		if (luna) {
			if (
				host.origin !== "https://api.openai.com" ||
				host.username || host.password
			) {
				return { status_code: 400, message: "GPT-6 Luna requires the official HTTPS host: api.openai.com" };
			}
			if (!this.#api_key?.trim())
				return { status_code: 400, message: "API key was not specified" };
		}

		const body: Record<string, unknown> = {
			model: this.model,
			messages: [{ role: "user", content }],
		};
		if (luna) {
			Object.assign(body, {
				reasoning_effort: "none",
				service_tier: "default",
				max_completion_tokens: COMPLETION_LIMITS[purpose],
				stream: false,
				store: false,
			});
		} else {
			// Keep the legacy request parameters for existing non-Luna selections.
			body.temperature = this.temperature;
		}

		let response;
		try {
			response = await requestUrl({
				throw: false,
				method: "POST",
				url: (luna ? host.origin : legacyHost) + "/v1/chat/completions",
				body: JSON.stringify(body),
				headers: {
					"Content-Type": "application/json",
					"Authorization": "Bearer " + (this.#api_key ?? ""),
				},
			});
		} catch {
			// Do not surface transport exceptions that might contain credentials or input.
			return { status_code: 503, message: "Could not reach the translation service. No retry was sent." };
		}

		if (response.status !== 200) {
			const hints: Record<number, string> = {
				400: "Check the selected model and request compatibility.",
				401: "Check the API key.",
				403: "Check the API key permissions and model access.",
				404: "The selected model or endpoint is not available.",
				429: "Check available credits and rate limits before trying again.",
			};
			// An API error can repeat a supplied key. Show status-based guidance instead.
			return {
				status_code: response.status,
				message: "Translation service returned HTTP " + response.status + ". " +
					(hints[response.status] ?? "No retry was sent."),
			};
		}

		let data: CompletionResponse | null;
		try {
			data = response.json as CompletionResponse | null;
		} catch {
			return { status_code: 502, message: "Translation service returned invalid JSON." };
		}
		const choice = data?.choices?.[0];
		if (choice?.finish_reason === "length") {
			return {
				status_code: 422,
				message: "The output limit was reached. No partial translation was applied; translate a shorter selection.",
			};
		}
		if (choice?.finish_reason !== "stop" || choice.message?.refusal) {
			return { status_code: 422, message: "The service did not return a completed translation. No partial output was applied." };
		}
		const output = choice.message?.content;
		if (typeof output !== "string" || !output.trim())
			return { status_code: 502, message: "The service returned an empty or invalid translation." };

		return { status_code: 200, content: output };
	}

	async service_validate(): Promise<ValidationResult> {
		const result = await this.#complete("Reply with OK only.", "validate");
		return { status_code: result.status_code, valid: result.status_code === 200, message: result.message };
	}

	async service_detect(text: string): Promise<DetectionResult> {
		const result = await this.#complete(
			"Identify the language of the input, please ONLY output its ISO639-1 code:\n" + text,
			"detect",
		);
		if (result.status_code !== 200)
			return { status_code: result.status_code, message: result.message };

		const language = result.content!.trim().toLowerCase();
		if (!/^[a-z]{2}$/.test(language))
			return { status_code: 422, message: "The service did not return a valid language code." };
		return { status_code: 200, detected_languages: [{ language, confidence: 1 }] };
	}

	async service_translate(
		text: string,
		from: string,
		to: string,
		options: ServiceOptions = {},
	): Promise<TranslationResult> {
		const prompt = from === "auto" ?
			"Translate following text to '" + to + "' without explanation, include ISO639-1 locale of the input in the first line:" :
			"Translate following text from '" + from + "' to '" + to + "' without explanation:";
		const result = await this.#complete(prompt + "\n" + text, "translate");
		if (result.status_code !== 200)
			return { status_code: result.status_code, message: result.message };

		const output = result.content!;
		if (from !== "auto")
			return { status_code: 200, translation: output };

		const first_newline = output.indexOf("\n");
		const language = output.substring(0, first_newline).trim().toLowerCase();
		const translation = output.substring(first_newline + 1).trimStart();
		if (first_newline < 0 || !/^[a-z]{2}$/.test(language) || !translation.trim()) {
			return {
				status_code: 422,
				message: "Automatic language detection returned an invalid result. Select the source language and try again manually.",
			};
		}
		return { status_code: 200, translation, detected_language: language };
	}

	async service_languages(): Promise<LanguagesFetchResult> {
		return { status_code: 200, languages: ALL_TRANSLATOR_LANGUAGES };
	}

	has_autodetect_capability(): boolean {
		return true;
	}
}
