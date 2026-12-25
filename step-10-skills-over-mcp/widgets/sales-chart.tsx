import {
	ErrorBox,
	LoadingBox,
	formatInteger,
	formatNumber,
	mountWidget,
	parseToolResult,
	type WidgetProps,
} from "./shared";

type SummaryRow = Record<string, unknown>;

type SalesSummaryData = {
	groupBy: string;
	rows: SummaryRow[];
	rowCount: number;
	filters: { from: string | null; to: string | null };
	note: string;
};

function text(value: unknown): string {
	return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

function labelFor(row: SummaryRow, groupBy: string): string {
	if (groupBy === "month") return text(row.month) || "Unknown month";
	if (groupBy === "product") return text(row.product) || text(row.product_id) || "Unknown product";
	return text(row.customer) || text(row.customer_id) || "Unknown customer";
}

function detailFor(row: SummaryRow, groupBy: string): string {
	if (groupBy === "month") {
		return `${formatInteger(text(row.orders) || 0)} orders · ${formatInteger(text(row.units) || 0)} units`;
	}
	if (groupBy === "product") {
		return `${formatInteger(text(row.units) || 0)} units`;
	}
	return `${formatInteger(text(row.orders) || 0)} orders`;
}

function SalesChart({ result, ready, connectError }: WidgetProps) {
	if (connectError) {
		return <ErrorBox title="Sales chart unavailable" message={connectError} />;
	}
	if (!result) {
		return (
			<LoadingBox
				label={ready ? "Loading sales summary…" : "Connecting to chat host…"}
			/>
		);
	}
	const { data, error } = parseToolResult<SalesSummaryData>(result);
	if (error || !data) {
		return <ErrorBox title="Could not show sales chart" message={error ?? "No sales summary was returned."} />;
	}
	const rows = Array.isArray(data.rows) ? data.rows : [];
	const groupBy = ["month", "product", "customer"].includes(data.groupBy)
		? data.groupBy
		: "month";
	const values = rows.map((row) => {
		const revenue = Number(text(row.revenue) || 0);
		return Number.isFinite(revenue) ? revenue : 0;
	});
	const maxValue = Math.max(...values, 0);
	const total = values.reduce((sum, value) => sum + value, 0);
	const groupLabel =
		groupBy === "month" ? "month" : groupBy === "product" ? "product" : "customer";
	const filters = data.filters ?? { from: null, to: null };
	const rangeLabel =
		filters.from || filters.to
			? `${filters.from ?? "start"} → ${filters.to ?? "today"}`
			: "All dates";

	return (
		<section className="widget" aria-label="Sales chart">
			<header className="widget-head">
				<h1 className="widget-title">Sales by {groupLabel}</h1>
				<p className="widget-subtitle">
					<span className="badge">{groupBy}</span> {rangeLabel}
				</p>
			</header>

			<div className="stat-row">
				<div className="stat">
					<span className="stat-label">Total revenue</span>
					<span className="stat-value">{formatNumber(total)}</span>
				</div>
				<div className="stat">
					<span className="stat-label">Rows</span>
					<span className="stat-value">{formatInteger(data.rowCount ?? rows.length)}</span>
				</div>
				<div className="stat">
					<span className="stat-label">Largest</span>
					<span className="stat-value">{formatNumber(maxValue)}</span>
				</div>
			</div>

			{rows.length === 0 ? (
				<div className="state">
					<p className="state-title">No sales to chart</p>
					<p className="state-text">
						There are no matching sales for this grouping and date range.
					</p>
				</div>
			) : (
				<div className="panel">
					<ul className="chart" aria-label={`Revenue by ${groupLabel}`}>
						{rows.map((row, index) => {
							const value = values[index] ?? 0;
							const width = maxValue > 0 ? Math.max(0, Math.min(100, (value / maxValue) * 100)) : 0;
							const label = labelFor(row, groupBy);
							return (
								<li className="bar-row" key={`${label}-${index}`}>
									<span className="bar-label">
										{label}
										<span className="sub">{detailFor(row, groupBy)}</span>
									</span>
									<span className="bar-track" aria-hidden="true">
										<span className="bar-fill" style={{ width: `${width}%` }} />
									</span>
									<span className="bar-value">{formatNumber(value)}</span>
								</li>
							);
						})}
					</ul>
				</div>
			)}

			{data.note ? <p className="footnote">{data.note}</p> : null}
		</section>
	);
}

mountWidget("SalesChart", SalesChart);
