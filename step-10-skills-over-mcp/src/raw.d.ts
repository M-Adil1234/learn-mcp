declare module "*.html?raw" {
	const content: string;
	export default content;
}

declare module "*.b64?raw" {
	const content: string;
	export default content;
}

declare module "*.md?raw" {
	const content: string;
	export default content;
}
