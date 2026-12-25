import {
	ErrorBox,
	LoadingBox,
	formatInteger,
	formatNumber,
	mountWidget,
	parseToolResult,
	type WidgetProps,
} from "./shared";

type OrderItem = {
	product_id: string;
	product_name: string;
	quantity: number;
	unit_price: string;
	line_total: string;
};

type Order = {
	order_id: string;
	ordered_at: string;
	customer_id: string;
	customer_name: string;
	customer_email: string;
	total: string;
	units: number;
	items: OrderItem[];
};

type ListOrdersData = {
	orders: Order[];
	page: {
		limit: number;
		returned: number;
		hasMore: boolean;
		nextCursor: string | null;
	};
	summary: {
		matchingOrders: number;
		matchingRevenue: string;
	};
};

function OrdersTable({ result, ready, connectError }: WidgetProps) {
	if (connectError) {
		return <ErrorBox title="Orders table unavailable" message={connectError} />;
	}
	if (!result) {
		return (
			<LoadingBox
				label={ready ? "Loading orders…" : "Connecting to chat host…"}
			/>
		);
	}
	const { data, error } = parseToolResult<ListOrdersData>(result);
	if (error || !data) {
		return <ErrorBox title="Could not show orders" message={error ?? "No order data was returned."} />;
	}
	if (!Array.isArray(data.orders)) {
		return (
			<ErrorBox
				title="Could not show orders"
				message="The order result was missing its orders list."
			/>
		);
	}

	const summary = data.summary ?? { matchingOrders: data.orders.length, matchingRevenue: "0" };
	const page = data.page ?? {
		limit: data.orders.length,
		returned: data.orders.length,
		hasMore: false,
		nextCursor: null,
	};

	return (
		<section className="widget" aria-label="Orders table">
			<header className="widget-head">
				<h1 className="widget-title">Orders</h1>
				<p className="widget-subtitle">
					Newest first, scoped to your company
				</p>
			</header>

			<div className="stat-row">
				<div className="stat">
					<span className="stat-label">Matching orders</span>
					<span className="stat-value">{formatInteger(summary.matchingOrders)}</span>
				</div>
				<div className="stat">
					<span className="stat-label">Matching revenue</span>
					<span className="stat-value">{formatNumber(summary.matchingRevenue)}</span>
				</div>
				<div className="stat">
					<span className="stat-label">On this page</span>
					<span className="stat-value">{formatInteger(page.returned)}</span>
				</div>
			</div>

			{data.orders.length === 0 ? (
				<div className="state">
					<p className="state-title">No orders match these filters</p>
					<p className="state-text">
						Try a wider date range or a different customer or product search.
					</p>
				</div>
			) : (
				<div className="panel">
					<div className="table-wrap">
						<table>
							<caption className="sr-only">
								Orders for the signed-in company, newest first
							</caption>
							<thead>
								<tr>
									<th scope="col">Order</th>
									<th scope="col">Date</th>
									<th scope="col">Customer</th>
									<th scope="col">Items</th>
									<th scope="col" className="num">
										Units
									</th>
									<th scope="col" className="num">
										Total
									</th>
								</tr>
							</thead>
							<tbody>
								{data.orders.map((order) => (
									<tr key={order.order_id}>
										<td className="mono">{order.order_id}</td>
										<td className="num">{order.ordered_at}</td>
										<td>
											{order.customer_name}
											<span className="sub">{order.customer_email}</span>
										</td>
										<td>
											<ul className="items">
												{(order.items ?? []).map((item) => (
													<li key={`${order.order_id}-${item.product_id}`}>
														{item.product_name}{" "}
														<span className="sub">
															×{item.quantity} @ {formatNumber(item.unit_price)}
														</span>
													</li>
												))}
											</ul>
										</td>
										<td className="num">{formatInteger(order.units)}</td>
										<td className="num">{formatNumber(order.total)}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				</div>
			)}

			<p className="footnote">
				Showing {formatInteger(page.returned)} order{page.returned === 1 ? "" : "s"} on this page.
				{page.hasMore
					? " More matching orders are available; ask to load the next page."
					: " That is all matching orders."}
			</p>
		</section>
	);
}

mountWidget("OrdersTable", OrdersTable);
