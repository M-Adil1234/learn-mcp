import {
	ErrorBox,
	LoadingBox,
	formatInteger,
	formatNumber,
	errorText,
	mountWidget,
	parseToolResult,
	type ToolResult,
	type WidgetProps,
} from "./shared";
import { useEffect, useRef, useState, type FormEvent } from "react";

type Customer = { customer_id: string; name: string; email: string };
type Product = { product_id: string; name: string; unit_price: string };
type OptionsData = { customers: Customer[]; products: Product[] };

type CreatedOrder = {
	order_id: string;
	customer_id: string;
	customer_name: string;
	customer_email: string;
	ordered_at: string;
	items: Array<{
		product_id: string;
		product_name: string;
		quantity: number;
		unit_price: string;
		line_total: string;
	}>;
	total: string;
};

type LineDraft = { key: number; productId: string; quantity: string };

function OrderForm({ app, result, ready, connectError }: WidgetProps) {
	const [options, setOptions] = useState<OptionsData | null>(null);
	const [created, setCreated] = useState<CreatedOrder | null>(null);
	const [resultError, setResultError] = useState<string | null>(null);
	const [formError, setFormError] = useState<string | null>(null);
	const [customerId, setCustomerId] = useState("");
	const [orderedAt, setOrderedAt] = useState("");
	const [lines, setLines] = useState<LineDraft[]>([
		{ key: 1, productId: "", quantity: "1" },
	]);
	const [busy, setBusy] = useState(false);
	const nextKey = useRef(2);
	const lastResult = useRef<ToolResult | undefined>(undefined);

	function applyToolResult(raw: ToolResult): boolean {
		const { data, error } = parseToolResult<
			Partial<OptionsData> & { order?: CreatedOrder }
		>(raw);
		if (error || !data) {
			setResultError(error ?? "The order form received no data.");
			setCreated(null);
			setOptions(null);
			return false;
		}
		if (data.order) {
			setResultError(null);
			setOptions(null);
			setCreated(data.order);
			setFormError(null);
			return true;
		}
		if (Array.isArray(data.customers) && Array.isArray(data.products)) {
			setResultError(null);
			setCreated(null);
			setOptions({ customers: data.customers, products: data.products });
			setFormError(null);
			return true;
		}
		setResultError("The order form could not read the tool result.");
		setCreated(null);
		setOptions(null);
		return false;
	}

	useEffect(() => {
		if (!result || result === lastResult.current) return;
		lastResult.current = result;
		applyToolResult(result);
		// applyToolResult only touches stable state setters.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [result]);

	if (connectError) {
		return <ErrorBox title="Order form unavailable" message={connectError} />;
	}
	if (!result) {
		return (
			<LoadingBox
				label={ready ? "Loading order form…" : "Connecting to chat host…"}
			/>
		);
	}
	if (resultError) {
		return <ErrorBox title="Could not open order form" message={resultError} />;
	}

	function updateLine(key: number, patch: Partial<LineDraft>) {
		setLines((current) =>
			current.map((line) => (line.key === key ? { ...line, ...patch } : line)),
		);
	}

	function addLine() {
		if (!options) return;
		const limit = Math.min(50, Math.max(1, options.products.length));
		if (lines.length >= limit) return;
		setLines((current) => [
			...current,
			{ key: nextKey.current++, productId: "", quantity: "1" },
		]);
	}

	function removeLine(key: number) {
		setLines((current) =>
			current.length > 1 ? current.filter((line) => line.key !== key) : current,
		);
	}

	async function handleSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (busy || !options) return;
		setFormError(null);
		if (!customerId) {
			setFormError("Choose a customer.");
			return;
		}
		const items: Array<{ product_id: string; quantity: number }> = [];
		const seen = new Set<string>();
		for (const [index, line] of lines.entries()) {
			if (!line.productId) {
				setFormError(`Choose a product for item ${index + 1}.`);
				return;
			}
			if (seen.has(line.productId)) {
				setFormError(
					"Each product can appear only once in an order. Combine its quantities on one line.",
				);
				return;
			}
			seen.add(line.productId);
			const quantity = Number(line.quantity);
			if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000) {
				setFormError(
					`Quantity for item ${index + 1} must be a whole number from 1 to 1000.`,
				);
				return;
			}
			items.push({ product_id: line.productId, quantity });
		}
		if (isInvalidDate(orderedAt)) {
			setFormError("Order date must be a valid date in YYYY-MM-DD format.");
			return;
		}
		const args: Record<string, unknown> = {
			customer_id: customerId,
			items,
		};
		if (orderedAt.trim()) args.ordered_at = orderedAt.trim();

		setBusy(true);
		try {
			const raw = await app.callServerTool({
				name: "create_order",
				arguments: args,
			});
			const { data, error } = parseToolResult<{ order?: CreatedOrder }>(raw);
			if (error || !data?.order) {
				setFormError(error ?? "The order could not be created.");
				return;
			}
			const order = data.order;
			setCreated(order);
			setOptions(null);
			setFormError(null);
			setCustomerId("");
			setOrderedAt("");
			setLines([{ key: nextKey.current++, productId: "", quantity: "1" }]);
			if (app.updateModelContext) {
				try {
					await app.updateModelContext({
						content: [
							{
								type: "text",
								text: `Created order ${order.order_id} for ${order.customer_name} on ${order.ordered_at}, total ${order.total}.`,
							},
						],
					});
				} catch {
					// Updating model context is optional in some hosts.
				}
			}
		} catch (error) {
			setFormError(`Could not reach the server: ${errorText(error)}`);
		} finally {
			setBusy(false);
		}
	}

	async function startAnotherOrder() {
		if (busy) return;
		setBusy(true);
		setFormError(null);
		try {
			const raw = await app.callServerTool({
				name: "open_order_form",
				arguments: {},
			});
			const { data, error } = parseToolResult<OptionsData>(raw);
			if (error || !data || !Array.isArray(data.customers) || !Array.isArray(data.products)) {
				setFormError(error ?? "Could not load the order form options.");
				return;
			}
			setCreated(null);
			setOptions({ customers: data.customers, products: data.products });
			setCustomerId("");
			setOrderedAt("");
			setLines([{ key: nextKey.current++, productId: "", quantity: "1" }]);
		} catch (error) {
			setFormError(`Could not reload the form: ${errorText(error)}`);
		} finally {
			setBusy(false);
		}
	}

	if (created) {
		return (
			<section className="widget" aria-label="Order created">
				<header className="widget-head">
					<h1 className="widget-title">Order confirmed</h1>
					<p className="widget-subtitle">Saved for your signed-in company</p>
				</header>
				<div className="state state-success">
					<p className="state-title">Order {created.order_id} created</p>
					<p className="state-text">
						{created.customer_name} ({created.customer_email}) · {created.ordered_at} ·
						Total {formatNumber(created.total)}
					</p>
					<div className="panel">
						<div className="table-wrap">
							<table>
								<caption className="sr-only">Items in the created order</caption>
								<thead>
									<tr>
										<th scope="col">Product</th>
										<th scope="col" className="num">
											Qty
										</th>
										<th scope="col" className="num">
											Unit price
										</th>
										<th scope="col" className="num">
											Line total
										</th>
									</tr>
								</thead>
								<tbody>
									{created.items.map((item) => (
										<tr key={item.product_id}>
											<td>{item.product_name}</td>
											<td className="num">{formatInteger(item.quantity)}</td>
											<td className="num">{formatNumber(item.unit_price)}</td>
											<td className="num">{formatNumber(item.line_total)}</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					</div>
					{formError ? (
						<p className="inline-error" role="alert">
							{formError}
						</p>
					) : null}
					<div className="btn-row">
						<button
							type="button"
							className="btn btn-primary"
							onClick={startAnotherOrder}
							disabled={busy}
						>
							{busy ? "Loading…" : "Create another order"}
						</button>
					</div>
				</div>
			</section>
		);
	}

	if (!options) {
		return <LoadingBox label="Loading order form…" />;
	}

	const canAdd = lines.length < Math.min(50, Math.max(1, options.products.length));
	const canSubmit =
		!busy && options.customers.length > 0 && options.products.length > 0;

	return (
		<section className="widget" aria-label="New order form">
			<header className="widget-head">
				<h1 className="widget-title">New order</h1>
				<p className="widget-subtitle">
					{formatInteger(options.customers.length)} customer
					{options.customers.length === 1 ? "" : "s"} ·{" "}
					{formatInteger(options.products.length)} product
					{options.products.length === 1 ? "" : "s"} from your company
				</p>
			</header>

			<form className="panel form" onSubmit={handleSubmit} noValidate>
				<div className="field">
					<label htmlFor="order-customer">Customer</label>
					<select
						id="order-customer"
						value={customerId}
						onChange={(event) => setCustomerId(event.target.value)}
						disabled={busy}
						required
					>
						<option value="">Choose a customer…</option>
						{options.customers.map((customer) => (
							<option key={customer.customer_id} value={customer.customer_id}>
								{customer.name} ({customer.email})
							</option>
						))}
					</select>
				</div>

				<div className="field">
					<label htmlFor="order-date">Order date</label>
					<input
						id="order-date"
						type="date"
						value={orderedAt}
						onChange={(event) => setOrderedAt(event.target.value)}
						disabled={busy}
					/>
					<span className="hint">Optional. Leave empty to use today in UTC.</span>
				</div>

				<fieldset className="field fieldset">
					<legend className="field-label">Items</legend>
					<div className="lines">
						{lines.map((line, index) => (
							<div className="line" key={line.key}>
								<div className="field">
									<label htmlFor={`order-product-${line.key}`}>
										Product for item {index + 1}
									</label>
									<select
										id={`order-product-${line.key}`}
										value={line.productId}
										onChange={(event) =>
											updateLine(line.key, { productId: event.target.value })
										}
										disabled={busy}
										required
									>
										<option value="">Choose a product…</option>
										{options.products.map((product) => (
											<option
												key={product.product_id}
												value={product.product_id}
												disabled={lines.some(
													(other) =>
														other.key !== line.key &&
														other.productId === product.product_id,
												)}
											>
												{product.name} — {formatNumber(product.unit_price)}
											</option>
										))}
									</select>
								</div>
								<div className="line-qty">
									<label htmlFor={`order-qty-${line.key}`}>Qty</label>
									<input
										id={`order-qty-${line.key}`}
										type="number"
										min={1}
										max={1000}
										step={1}
										inputMode="numeric"
										value={line.quantity}
										onChange={(event) =>
											updateLine(line.key, { quantity: event.target.value })
										}
										disabled={busy}
										required
									/>
								</div>
								<button
									type="button"
									className="btn btn-danger"
									onClick={() => removeLine(line.key)}
									disabled={busy || lines.length === 1}
									aria-label={`Remove item ${index + 1}`}
								>
									Remove
								</button>
							</div>
						))}
					</div>
					<div className="btn-row">
						<button
							type="button"
							className="btn"
							onClick={addLine}
							disabled={busy || !canAdd}
						>
							+ Add item
						</button>
					</div>
				</fieldset>

				{formError ? (
					<p className="inline-error" role="alert">
						{formError}
					</p>
				) : null}

				<div className="btn-row">
					<button type="submit" className="btn btn-primary" disabled={!canSubmit}>
						{busy ? "Creating order…" : "Create order"}
					</button>
				</div>
				{!options.customers.length || !options.products.length ? (
					<p className="hint">
						Your company needs at least one customer and one product before an order can
						be created.
					</p>
				) : null}
			</form>
			<p className="footnote">
				Your company comes from your sign-in; the form cannot choose or change it.
				Submitting calls create_order on this server.
			</p>
		</section>
	);
}

function isInvalidDate(value: string): boolean {
	if (!value.trim()) return false;
	return !/^\d{4}-\d{2}-\d{2}$/.test(value.trim());
}

mountWidget("OrderForm", OrderForm);
