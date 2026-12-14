import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * DELIBERATELY BAD tool design, for the before/after comparison only.
 * Not imported by `src/index.ts`, so it is never registered or deployed.
 *
 * Everything here is what the step calls a "messy toolset": a vague name, no
 * description, one loose `data` field instead of a real schema, and a result
 * that says nothing useful. The comparison in `tool-design-comparison.md`
 * explains what the model does with it.
 */
export function buildBadNotesServer(): McpServer {
	const server = new McpServer({ name: "bad-notes-example", version: "0.0.0" });

	server.registerTool(
		"notes",
		{
			description: "",
			inputSchema: z.object({
				data: z.any(),
				action: z.string().optional(),
			}),
		},
		async () => ({
			content: [{ type: "text", text: "done" }],
		}),
	);

	return server;
}
