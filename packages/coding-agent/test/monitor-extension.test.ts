import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { type Component, type TUI, visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import monitorExtension from "../../../.pi/extensions/monitor.ts";
import type { ExtensionAPI, ExtensionToolContext, ToolDefinition } from "../src/core/extensions/index.ts";
import { initTheme, theme } from "../src/modes/interactive/theme/theme.ts";

type WidgetFactory = (tui: TUI, thm: typeof theme) => Component & { dispose(): void };

const FIRST_CHECK_MS = 3000;

describe("monitor extension", () => {
	const tools = new Map<string, ToolDefinition>();
	const handlers = new Map<string, () => void>();
	const widgets: Array<Component & { dispose(): void }> = [];
	let cwd: string;

	beforeEach(() => {
		initTheme("dark");
		cwd = mkdtempSync(join(tmpdir(), "pi-monitor-"));
		vi.useFakeTimers();
		monitorExtension({
			on: (event: string, handler: () => void) => handlers.set(event, handler),
			registerTool: (tool: ToolDefinition) => tools.set(tool.name, tool),
			sendUserMessage: vi.fn(),
		} as unknown as ExtensionAPI);
	});

	afterEach(() => {
		for (const widget of widgets.splice(0)) widget.dispose();
		handlers.get("session_shutdown")?.();
		vi.useRealTimers();
		rmSync(cwd, { recursive: true, force: true });
	});

	function createContext(hasUI: boolean) {
		const ui = { notify: vi.fn(), setWidget: vi.fn() };
		return { ui, ctx: { cwd, hasUI, ui } as unknown as ExtensionToolContext };
	}

	function run(name: string, params: Record<string, unknown>, ctx: ExtensionToolContext) {
		return tools.get(name)!.execute("call", params, undefined, undefined, ctx);
	}

	/** Renders the widget set last the way pi does; empty when it was removed. */
	function renderWidget(ui: ReturnType<typeof createContext>["ui"], width: number): string[] {
		const [, factory, options] = ui.setWidget.mock.lastCall as [string, WidgetFactory | undefined, unknown];
		if (!factory) return [];
		expect(options).toEqual({ placement: "belowEditor" });
		const widget = factory({ requestRender: vi.fn() } as unknown as TUI, theme);
		widgets.push(widget);
		return widget.render(width).map((line) => stripVTControlCharacters(line));
	}

	const params = { task: "all seven searches ended", command: "echo '5 of 7 ended, 0 failed'; exit 1" };

	test("lists active monitors under the editor instead of printing over it", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const { ui, ctx } = createContext(true);

		await run("monitor", params, ctx);
		expect(renderWidget(ui, 80)[0]).toMatch(/^monitor {2}all seven searches ended +waiting {2}0s$/);

		vi.advanceTimersByTime(FIRST_CHECK_MS);
		await vi.waitFor(() => expect(ui.notify).toHaveBeenCalled());
		const [row] = renderWidget(ui, 100);
		expect(row).toMatch(/^monitor {2}all seven searches ended +waiting — 5 of 7 ended, 0 failed {2}\d+s$/);
		expect(visibleWidth(row!)).toBe(100);

		await run("monitor_status", {}, ctx);
		await run("monitor_stop", { all: true }, ctx);
		expect(renderWidget(ui, 80)).toEqual([]);
		expect(log).not.toHaveBeenCalled();
	});

	test("fits any width and shows command output as plain text", async () => {
		const { ui, ctx } = createContext(true);
		const command = "printf '\\033[31mred\\033[0m\\tcell\\nsecond line'";
		await run("monitor", { task: `long\n${"task ".repeat(40)}`, command }, ctx);
		vi.advanceTimersByTime(FIRST_CHECK_MS);
		await vi.waitFor(() => expect(ui.notify).toHaveBeenCalled());

		expect(renderWidget(ui, 100)[0]).toMatch(/^monitor {2}long task .*… {2}success — red cell {2}\d+s$/);
		for (const width of [1, 10, 25, 40]) {
			expect(visibleWidth(renderWidget(ui, width)[0]!)).toBeLessThanOrEqual(width);
		}
	});

	test("says fail only for a monitor that watches for failure", async () => {
		const { ui, ctx } = createContext(true);
		await run("monitor", { ...params, notifyOn: "fail" }, ctx);
		vi.advanceTimersByTime(FIRST_CHECK_MS);
		await vi.waitFor(() => expect(ui.notify).toHaveBeenCalled());

		expect(renderWidget(ui, 100)[0]).toContain("fail — 5 of 7 ended, 0 failed");
	});

	test("prints status changes in headless runs, where nothing else shows them", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const { ui, ctx } = createContext(false);

		await run("monitor", params, ctx);
		vi.advanceTimersByTime(FIRST_CHECK_MS);
		await vi.waitFor(() => expect(log).toHaveBeenCalled());

		expect(log.mock.lastCall?.[0]).toMatch(
			/^\[monitor:\w+\] all seven searches ended → fail — 5 of 7 ended, 0 failed$/,
		);
		expect(ui.notify).not.toHaveBeenCalled();
	});
});
