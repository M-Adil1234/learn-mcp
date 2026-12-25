import { mkdir, readFile, writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);

const WIDGETS = [
	{ name: "orders-table", entry: "widgets/orders-table.tsx", title: "Orders table" },
	{ name: "sales-chart", entry: "widgets/sales-chart.tsx", title: "Sales chart" },
	{ name: "order-form", entry: "widgets/order-form.tsx", title: "Order form" },
];

// The iframe CSP blocks CDN script fetches, so the ext-apps browser bundle is
// inlined into every widget. Rewrite its ESM export into globalThis.ExtApps.
const extBundlePath = require.resolve("@modelcontextprotocol/ext-apps/app-with-deps");
const rawExt = await readFile(extBundlePath, "utf8");
const extBundle = rawExt.replace(/export\{([^}]+)\};?\s*$/, (_, body) => {
	const pairs = body
		.split(",")
		.map((pair) => {
			const [local, exported] = pair.split(" as ").map((part) => part.trim());
			return `${exported ?? local}:${local}`;
		})
		.join(",");
	return `globalThis.ExtApps={${pairs}};`;
});
if (!extBundle.includes("globalThis.ExtApps=")) {
	throw new Error("Could not rewrite the @modelcontextprotocol/ext-apps browser bundle.");
}

const css = await readFile(path.join(root, "widgets/theme.css"), "utf8");
const outputDir = path.join(root, "src/widgets");
await mkdir(outputDir, { recursive: true });

function safeInlineScript(source) {
	return source.replace(/<\/script/gi, "<\\/script");
}

for (const widget of WIDGETS) {
	const result = await build({
		absWorkingDir: root,
		entryPoints: [widget.entry],
		bundle: true,
		format: "iife",
		platform: "browser",
		target: ["es2022"],
		jsx: "automatic",
		minify: true,
		write: false,
		logLevel: "warning",
		define: {
			"process.env.NODE_ENV": '"production"',
		},
	});
	const widgetJs = safeInlineScript(result.outputFiles[0].text);
	const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${widget.title}</title>
<style>${css}</style>
</head>
<body>
<div id="root"></div>
<script type="module">
${safeInlineScript(extBundle)}
${widgetJs}
</script>
</body>
</html>
`;
	// Widgets are stored gzip+base64 in the Worker bundle. The source HTML is
	// ~500 KB per widget (React + the inlined MCP Apps runtime); compressing it
	// keeps the Worker bundle small enough for fast cold starts, and the server
	// decompresses each widget once when its ui:// resource is read.
	const packed = gzipSync(Buffer.from(html, "utf8"), { level: 9 }).toString("base64");
	const outFile = path.join(outputDir, `${widget.name}.html.gz.b64`);
	await writeFile(outFile, packed, "utf8");
	console.log(
		`Built ${widget.name}: ${(html.length / 1024).toFixed(1)} KB -> ${(packed.length / 1024).toFixed(1)} KB gzip/base64 -> src/widgets/${widget.name}.html.gz.b64`,
	);
}

