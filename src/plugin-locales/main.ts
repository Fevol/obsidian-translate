import { Plugin } from "obsidian";
import { registerPluginLocales } from "./integration";

export default class PluginLocales extends Plugin {
	onload() {
		registerPluginLocales(this);
	}
}
