-- 002: First normal form (1NF). Every cell must hold one value and there
-- must be no repeating groups. The flat rows that put several products and
-- categories in one cell break 1NF and cannot be stored as one atomic row,
-- so they stay in staging.flat_sales for compare_designs and are excluded
-- from the normalized tables. The remaining flat rows become sales_1nf.
CREATE TABLE staging.sales_1nf (
	id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
	org_id text NOT NULL,
	order_id text NOT NULL,
	order_date date NOT NULL,
	customer_name text NOT NULL,
	customer_email text NOT NULL,
	customer_city text NOT NULL,
	product_name text NOT NULL,
	category_name text NOT NULL,
	quantity integer NOT NULL CHECK (quantity > 0),
	unit_price numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
	CONSTRAINT sales_1nf_atomic_product CHECK (product_name !~ ','),
	CONSTRAINT sales_1nf_atomic_category CHECK (category_name !~ ','),
	CONSTRAINT sales_1nf_atomic_customer CHECK (customer_name !~ ',')
);

INSERT INTO staging.sales_1nf
	(org_id, order_id, order_date, customer_name, customer_email, customer_city,
	 product_name, category_name, quantity, unit_price)
SELECT org_id, order_id, order_date, customer_name, customer_email, customer_city,
       product_name, category_name, quantity, unit_price
FROM staging.flat_sales
WHERE product_name !~ ','
  AND category_name !~ ','
  AND customer_name !~ ','
  AND customer_email !~ ',';

COMMENT ON TABLE staging.sales_1nf IS
	'1NF staging rows: one product and one category per cell; multi-value flat rows are excluded.';
