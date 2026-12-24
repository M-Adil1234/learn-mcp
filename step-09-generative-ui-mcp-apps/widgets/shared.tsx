import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

export type ToolContent = { type: string; text?: string };

export type ToolResult = {
	content?: ToolContent[];
	structuredContent?: unknown;
	isError?: boolean;
};

export type HostContext = {
	theme?: string;
	styles?: { variables?: Record<string, string> };
	safeAreaInsets?: {
		top?: number;
		right?: number;
		bottom?: number;
		left?: number;
	};
};

export type WidgetApp = {
	connect(): Promise<void>;
	getHostContext(): HostContext | undefined;
	onhostcontextchanged?: (ctx: HostContext) => void;
	ontoolresult?: (result: ToolResult) => void;
	ontoolinput?: (params: { arguments?: Record<string, unknown> }) => void;
	callServerTool(params: {
		name: string;
		arguments?: Record<string, unknown>;
	}): Promise<ToolResult>;
	sendMessage?(params: { role: "user"; content: ToolContent[] }): Promise<void> | void;
	updateModelContext?(params: { content: ToolContent[] }): Promise<void> | void;
};

type ExtAppsGlobal = {
	App: new (
		info: { name: string; version: string },
		capabilities: Record<string, unknown>,
		options?: { autoResize?: boolean },
	) => WidgetApp;
	applyHostStyleVariables?: (variables: Record<string, string>) => void;
};

function extApps(): ExtAppsGlobal | undefined {
	return (globalThis as { ExtApps?: ExtAppsGlobal }).ExtApps;
}

export type WidgetProps = {
	app: WidgetApp;
	result?: ToolResult;
	input?: Record<string, unknown>;
	ready: boolean;
	connectError?: string;
};

function applyHostContext(ctx: HostContext | undefined): void {
	const root = document.documentElement;
	root.classList.toggle("dark", ctx?.theme === "dark");
	if (ctx?.styles?.variables) {
		extApps()?.applyHostStyleVariables?.(ctx.styles.variables);
	}
	const insets = ctx?.safeAreaInsets;
	if (insets) {
		const set = (name: string, value: number | undefined) => {
			root.style.setProperty(name, `${Math.max(0, Number(value) || 0)}px`);
		};
		set("--safe-top", insets.top);
		set("--safe-right", insets.right);
		set("--safe-bottom", insets.bottom);
		set("--safe-left", insets.left);
	}
}

export function parseToolResult<T>(
	result: ToolResult | undefined,
): { data?: T; error?: string } {
	if (!result) return {};
	const text = result.content
		?.filter((block) => block.type === "text" && typeof block.text === "string")
		.map((block) => block.text)
		.join("\n")
		.trim();
	if (result.isError) {
		return { error: text || "The tool returned an error." };
	}
	if (result.structuredContent && typeof result.structuredContent === "object") {
		return { data: result.structuredContent as T };
	}
	if (text) {
		try {
			return { data: JSON.parse(text) as T };
		} catch {
			return { error: "The tool returned data in an unexpected format." };
		}
	}
	return { error: "The tool returned no data." };
}

export function errorText(error: unknown): string {
	if (error instanceof Error && error.message) return error.message;
	if (typeof error === "string" && error) return error;
	return "Something went wrong. Please try again.";
}

export function LoadingBox({ label }: { label: string }) {
	return (
		<div className="state" role="status" aria-live="polite">
			<p className="state-title">{label}</p>
		</div>
	);
}

export function ErrorBox({
	title = "Something went wrong",
	message,
	children,
}: {
	title?: string;
	message: string;
	children?: ReactNode;
}) {
	return (
		<div className="state state-error" role="alert">
			<p className="state-title">{title}</p>
			<p className="state-text">{message}</p>
			{children}
		</div>
	);
}

export function formatNumber(value: string | number): string {
	const number = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(number)) return String(value);
	return new Intl.NumberFormat(undefined, {
		minimumFractionDigits: 2,
		maximumFractionDigits: 2,
	}).format(number);
}

export function formatInteger(value: string | number): string {
	const number = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(number)) return String(value);
	return new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(number);
}

function WidgetHost({
	app,
	Component,
}: {
	app: WidgetApp;
	Component: ComponentType<WidgetProps>;
}) {
	const [state, setState] = useState<{
		result?: ToolResult;
		input?: Record<string, unknown>;
		ready: boolean;
		connectError?: string;
	}>({ ready: false });

	useEffect(() => {
		let active = true;
		app.ontoolresult = (result) => {
			if (!active) return;
			setState((previous) => ({ ...previous, result }));
		};
		app.ontoolinput = (params) => {
			if (!active) return;
			setState((previous) => ({ ...previous, input: params.arguments }));
		};
		app.onhostcontextchanged = (ctx) => {
			applyHostContext(ctx);
		};
		void (async () => {
			try {
				await app.connect();
				if (!active) return;
				applyHostContext(app.getHostContext());
				setState((previous) => ({ ...previous, ready: true }));
			} catch {
				if (!active) return;
				setState((previous) => ({
					...previous,
					connectError: "This widget could not connect to the chat host.",
				}));
			}
		})();
		return () => {
			active = false;
			app.ontoolresult = undefined;
			app.ontoolinput = undefined;
			app.onhostcontextchanged = undefined;
		};
	}, [app]);

	return (
		<Component
			app={app}
			result={state.result}
			input={state.input}
			ready={state.ready}
			connectError={state.connectError}
		/>
	);
}

export function mountWidget(name: string, Component: ComponentType<WidgetProps>): void {
	const container = document.getElementById("root");
	if (!container) return;
	const root = createRoot(container);
	const ext = extApps();
	if (!ext?.App) {
		root.render(
			<ErrorBox
				title="Widget unavailable"
				message="The host did not provide the MCP Apps runtime."
			/>,
		);
		return;
	}
	const app = new ext.App(
		{ name, version: "1.0.0" },
		{},
		{ autoResize: true },
	);
	applyHostContext(app.getHostContext());
	root.render(<WidgetHost app={app} Component={Component} />);
}
