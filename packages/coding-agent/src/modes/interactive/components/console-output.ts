import { theme } from "../theme/theme.ts";
import { ThemedText } from "./themed-text.ts";

/** Room for a few stack traces, but not for an extension that logs every event. */
const MAX_LENGTH = 4000;

/** Captured console and stderr output as one warning, which later output extends. Only its end is kept. */
export class ConsoleOutputComponent extends ThemedText {
	private readonly state: { text: string; latest: string };

	constructor(output: string) {
		const state = { text: truncateStart(output), latest: output };
		super(() => theme.fg("warning", `Warning: ${state.text}`), 1, 0);
		this.state = state;
	}

	/** Adds output below the earlier one. Returns false if it only repeats the latest, which changes nothing. */
	append(output: string): boolean {
		if (output === this.state.latest) return false;
		this.state.latest = output;
		this.state.text = truncateStart(`${this.state.text}\n${output}`);
		this.invalidate();
		return true;
	}
}

function truncateStart(text: string): string {
	return text.length > MAX_LENGTH ? `…${text.slice(-MAX_LENGTH)}` : text;
}
