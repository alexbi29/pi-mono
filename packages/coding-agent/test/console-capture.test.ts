import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ProcessTerminal } from "@earendil-works/pi-tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConsoleCapturingTerminal, captureConsole } from "../src/modes/interactive/console-capture.ts";

const capturePath = resolve(__dirname, "../src/modes/interactive/console-capture.ts");
const sourceResolverUrl = pathToFileURL(resolve(__dirname, "../src/experimental/source-resolver.ts")).href;

/** Longer than output waits to be handed over. */
const FLUSHED_MS = 1000;

const isTTY = Object.getOwnPropertyDescriptor(process.stderr, "isTTY");
let release: (() => void) | undefined;

function setStderrTTY(value: boolean): void {
	Object.defineProperty(process.stderr, "isTTY", { value, configurable: true });
}

function capture() {
	const onOutput = vi.fn<(text: string) => void>();
	release = captureConsole(onOutput);
	return onOutput;
}

beforeEach(() => {
	vi.useFakeTimers();
	setStderrTTY(true);
});

afterEach(() => {
	release?.();
	release = undefined;
	vi.useRealTimers();
	if (isTTY) Object.defineProperty(process.stderr, "isTTY", isTTY);
	else Reflect.deleteProperty(process.stderr, "isTTY");
});

describe("captureConsole", () => {
	it("hands console and stderr output over in one batch and prints none of it", () => {
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const onOutput = capture();

		console.log("[monitor:m1] deploy finished → %s", "success");
		console.warn("[pi-subagents] corrupt status");
		console.dir({ b: 2 });
		process.stderr.write("raw stderr\n");
		// Not while the caller runs: it may be a component that is rendering.
		expect(onOutput).not.toHaveBeenCalled();
		vi.advanceTimersByTime(FLUSHED_MS);

		expect(onOutput.mock.calls).toEqual([
			["[monitor:m1] deploy finished → success\n[pi-subagents] corrupt status\n{ b: 2 }\nraw stderr"],
		]);
		expect(stdout).not.toHaveBeenCalled();
		expect(stderr).not.toHaveBeenCalled();
	});

	it("captures through a console object a library kept before", () => {
		const logger = console;
		const onOutput = capture();

		logger.info("kept reference");
		vi.advanceTimersByTime(FLUSHED_MS);

		expect(onOutput).toHaveBeenCalledWith("kept reference");
	});

	it("leaves direct stdout writes to the terminal", () => {
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		const onOutput = capture();

		process.stdout.write("\x1b]777;notify;pi;done\x07");
		vi.advanceTimersByTime(FLUSHED_MS);

		expect(stdout).toHaveBeenCalledWith("\x1b]777;notify;pi;done\x07");
		expect(onOutput).not.toHaveBeenCalled();
	});

	it("removes escape sequences and control characters and drops blank output", () => {
		const onOutput = capture();

		process.stderr.write("\x1b[2K\r\x07");
		vi.advanceTimersByTime(FLUSHED_MS);
		expect(onOutput).not.toHaveBeenCalled();

		process.stderr.write("\x1b[31mred\x1b[0m\x07\r\n50%\r100%\n");
		vi.advanceTimersByTime(FLUSHED_MS);
		expect(onOutput.mock.calls).toEqual([["red\n50%\n100%"]]);
	});

	it("leaves redirected stderr alone", () => {
		setStderrTTY(false);
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const onOutput = capture();

		console.error("to the file");
		console.log("to the screen");
		vi.advanceTimersByTime(FLUSHED_MS);

		expect(stderr.mock.calls.map(([chunk]) => chunk)).toEqual(["to the file\n"]);
		expect(onOutput.mock.calls).toEqual([["to the screen"]]);
	});

	it("restores the console when released and still hands over the rest", () => {
		const { log, error } = console;
		const stderrWrite = process.stderr.write;
		const onOutput = capture();
		expect(console.log).not.toBe(log);

		console.log("last words");
		release?.();
		expect(console.log).toBe(log);
		expect(console.error).toBe(error);
		expect(process.stderr.write).toBe(stderrWrite);

		vi.advanceTimersByTime(FLUSHED_MS);
		expect(onOutput.mock.calls).toEqual([["last words"]]);
	});

	// The second case is a crash: InteractiveMode stops the TUI, then prints its report and exits.
	it.each(["", 'release(); console.error("crash report");'])(
		"prints what is pending when the process exits",
		(stop) => {
			const script = `
			import { captureConsole } from ${JSON.stringify(pathToFileURL(capturePath).href)};
			process.stderr.isTTY = true;
			const release = captureConsole(() => {});
			console.log("loading");
			console.error("Missing API key");
			${stop}
			process.exit(1);
		`;
			const child = spawnSync(
				process.execPath,
				["--import", sourceResolverUrl, "--input-type=module", "--eval", script],
				{ encoding: "utf8" },
			);

			expect(child).toMatchObject({ status: 1, stdout: "" });
			expect(child.stderr).toBe(`${stop && "crash report\n"}loading\nMissing API key\n`);
		},
	);

	it("no longer prints at exit what was handed over", () => {
		const listeners = process.listenerCount("exit");
		capture();

		console.log("first");
		vi.advanceTimersByTime(FLUSHED_MS);
		console.log("second");
		expect(process.listenerCount("exit")).toBe(listeners + 1);
		vi.advanceTimersByTime(FLUSHED_MS);

		expect(process.listenerCount("exit")).toBe(listeners);
	});
});

describe("ConsoleCapturingTerminal", () => {
	it("captures from every start until the next stop", () => {
		vi.spyOn(ProcessTerminal.prototype, "start").mockImplementation(() => {});
		vi.spyOn(ProcessTerminal.prototype, "stop").mockImplementation(() => {});
		const { log } = console;
		const onOutput = vi.fn<(text: string) => void>();
		const terminal = new ConsoleCapturingTerminal(onOutput);
		release = () => terminal.stop();
		expect(console.log).toBe(log);

		terminal.start(
			() => {},
			() => {},
		);
		console.log("first");
		vi.advanceTimersByTime(FLUSHED_MS);
		terminal.stop();
		// Leaving fullscreen with its transcript stops the terminal twice.
		terminal.stop();
		expect(console.log).toBe(log);

		terminal.start(
			() => {},
			() => {},
		);
		console.log("second");
		vi.advanceTimersByTime(FLUSHED_MS);
		terminal.stop();
		expect(console.log).toBe(log);
		expect(onOutput.mock.calls).toEqual([["first"], ["second"]]);
	});
});
