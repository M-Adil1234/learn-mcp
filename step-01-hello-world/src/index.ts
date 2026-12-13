import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

const SERVER_NAME = "learn-mcp-step-01";
const SERVER_VERSION = "1.0.0";

const greetInput = z.object({
	name: z
		.string()
		.min(1, "name is required")
		.max(80, "name must be 80 characters or fewer")
		.describe("The name of the person to greet, for example 'Ada'."),
});

const greetOutput = z.object({
	greeting: z.string().describe("A short, friendly greeting for that person."),
});

const timeInput = z.object({
	timezone: z
		.string()
		.min(1)
		.optional()
		.describe(
			"An IANA time zone name, for example 'Asia/Karachi' or 'Europe/London'. Defaults to 'UTC'.",
		),
});

const timeOutput = z.object({
	time: z.string().describe("The current local date and time, formatted for people."),
	timezone: z.string().describe("The IANA time zone the time was rendered in."),
});

/**
 * Builds a fresh MCP server for one request. Nothing in here is shared between
 * requests: the handler below calls this factory on every call, so two callers
 * can never see each other's data.
 */
function buildServer(): McpServer {
	const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

	server.registerTool(
		"greet",
		{
			title: "Greet someone",
			description:
				"Returns a short, friendly greeting for one person. Use it when the user says hello, or asks you to greet somebody by name.",
			inputSchema: greetInput,
			outputSchema: greetOutput,
		},
		async ({ name }) => {
			const greeting = `Hello, ${name.trim()}!`;
			return {
				content: [{ type: "text", text: greeting }],
				structuredContent: { greeting },
			};
		},
	);

	server.registerTool(
		"get_time",
		{
			title: "Get the current time",
			description:
				"Returns the current date and time in a given IANA time zone (UTC when no zone is given). Use it when the user asks what time or date it is.",
			inputSchema: timeInput,
			outputSchema: timeOutput,
		},
		async ({ timezone }) => {
			const zone = timezone?.trim() || "UTC";
			let formatted: string;
			try {
				formatted = new Intl.DateTimeFormat("en-GB", {
					timeZone: zone,
					dateStyle: "full",
					timeStyle: "long",
				}).format(new Date());
			} catch {
				return {
					content: [
						{
							type: "text",
							text: `I don't know the time zone "${zone}". Use an IANA name such as "Asia/Karachi", "Europe/London" or "America/New_York".`,
						},
					],
					isError: true,
				};
			}
			return {
				content: [{ type: "text", text: `${formatted} (${zone})` }],
				structuredContent: { time: formatted, timezone: zone },
			};
		},
	);

	return server;
}

/**
 * Created once, at module level: it holds no request data, only the factory.
 */
const handler = createMcpHandler(buildServer, { route: "/mcp" });

export default {
	fetch: handler,
} satisfies ExportedHandler<Env>;
