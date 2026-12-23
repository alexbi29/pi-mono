import { Console } from "node:console";
import { writeSync } from "node:fs";
import { Writable } from "node:stream";
import { ProcessTerminal } from "@earendil-works/pi-tui";
import { stripAnsi } from "../../utils/ansi.ts";
import { sanitizeBinaryOutput } from "../../utils/shell.ts";

/** Batches output that is written together. */
const FLUSH_DELAY_MS = 100;

/**
 * The process terminal, which also captures console and stderr output from start() to stop().
 *
 * Extensions and libraries log with calls like `console.error("[name] ...")`. The TUI leaves the cursor in the editor,
 * so such a line would be printed into the input and stay there until the user types: the TUI redraws only rows it
 * changed itself.
 */
export class ConsoleCapturingTerminal extends ProcessTerminal {
	private readonly onOutput: (text: string) => void;
	private release: (() => void) | undefined;

	constructor(onOutput: (text: string) => void) {
		super();
		this.onOutput = onOutput;
	}

	override start(onInput: (data: string) => void, onResize: () => void): void {
		super.start(onInput, onResize);
		this.release ??= captureConsole(this.onOutput);
	}

	override stop(): void {
		this.release?.();
		this.release = undefined;
		super.stop();
	}
}

/**
 * Sends console and stderr output of this process to `onOutput`, in batches and as plain text, until the returned
 * function is called. Direct `process.stdout.write()` calls are not captured: the TUI draws with them, and extensions
 * send escape sequences with them, such as desktop notifications.
 */
export function captureConsole(onOutput: (text: string) => void): () => void {
	let pending = "";
	const flush = () => {
		process.off("exit", printPending);
		const text = sanitizeBinaryOutput(stripAnsi(pending)).replace(/\r\n?/g, "\n").trim();
		pending = "";
		if (text) onOutput(text);
	};
	// Often the reason for the exit, such as an extension's fatal error, and no later frame would show it.
	const printPending = () => {
		try {
			writeSync(process.stderr.fd, pending);
		} catch {
			// The terminal may already be gone.
		}
	};
	const sink = new Writable({
		write(chunk: Buffer, _encoding, done) {
			if (!pending) {
				// Not right away: the writer may be a component that is rendering.
				setTimeout(flush, FLUSH_DELAY_MS);
				process.once("exit", printPending);
			}
			pending += chunk.toString();
			done();
		},
	});

	// Patched in place, since libraries keep the console object (`logger: console`).
	const originalConsole = { ...console };
	const originalStderrWrite = process.stderr.write;
	Object.assign(console, new Console({ stdout: sink, stderr: process.stderr }));
	// Redirected stderr (`pi 2>errors.log`) never reaches the screen.
	if (process.stderr.isTTY) process.stderr.write = sink.write.bind(sink) as typeof process.stderr.write;

	return () => {
		Object.assign(console, originalConsole);
		process.stderr.write = originalStderrWrite;
	};
}
