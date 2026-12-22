-- 003: Second normal form (2NF). In the flat table the key of an order line
-- is (order_id, product_name); customer facts depend only on order_id and
-- product facts depend only on product_name, so they are partial
-- dependencies. Move each fact to a table keyed by the whole identity it
-- depends on: customers, products, orders and order_items. Every key carries
-- org_id so rows can only link to rows of the same company.
CREATE TABLE public.customers (
	org_id text NOT NULL,
	customer_id text NOT NULL,
	name text NOT NULL CHECK (length(trim(name)) > 0),
	email text NOT NULL CHECK (email = lower(email)),
	city text NOT NULL CHECK (length(trim(city)) > 0),
	PRIMARY KEY (org_id, customer_id),
	UNIQUE (org_id, email)
);

INSERT INTO public.customers (org_id, customer_id, name, email, city)
SELECT DISTINCT ON (org_id, lower(customer_email))
	org_id,
	'cus_' || substr(md5(lower(customer_email)), 1, 12),
	customer_name,
	lower(customer_email),
	customer_city
FROM staging.sales_1nf
ORDER BY org_id, lower(customer_email), order_date DESC, id DESC;

CREATE TABLE public.products (
	org_id text NOT NULL,
	product_id text NOT NULL,
	name text NOT NULL CHECK (length(trim(name)) > 0),
	category_name text NOT NULL CHECK (length(trim(category_name)) > 0),
	unit_price numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
	PRIMARY KEY (org_id, product_id),
	UNIQUE (org_id, name)
);

INSERT INTO public.products (org_id, product_id, name, category_name, unit_price)
SELECT DISTINCT ON (org_id, lower(product_name))
	org_id,
	'prd_' || substr(md5(lower(product_name)), 1, 12),
	product_name,
	category_name,
	unit_price
FROM staging.sales_1nf
ORDER BY org_id, lower(product_name), order_date DESC, id DESC;

CREATE TABLE public.orders (
	org_id text NOT NULL,
	order_id text NOT NULL,
	customer_id text NOT NULL,
	ordered_at date NOT NULL,
	PRIMARY KEY (org_id, order_id),
	FOREIGN KEY (org_id, customer_id)
		REFERENCES public.customers (org_id, customer_id)
);

INSERT INTO public.orders (org_id, order_id, customer_id, ordered_at)
SELECT DISTINCT ON (org_id, order_id)
	org_id,
	order_id,
	'cus_' || substr(md5(lower(customer_email)), 1, 12),
	order_date
FROM staging.sales_1nf
ORDER BY org_id, order_id, id;

CREATE TABLE public.order_items (
	org_id text NOT NULL,
	order_id text NOT NULL,
	product_id text NOT NULL,
	quantity integer NOT NULL CHECK (quantity > 0),
	-- Deliberate copy on purpose (the price at the time of sale), so a later
	-- catalog price change never rewrites old invoices.
	unit_price numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
	PRIMARY KEY (org_id, order_id, product_id),
	FOREIGN KEY (org_id, order_id)
		REFERENCES public.orders (org_id, order_id) ON DELETE CASCADE,
	FOREIGN KEY (org_id, product_id)
		REFERENCES public.products (org_id, product_id)
);

INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT
	org_id,
	order_id,
	'prd_' || substr(md5(lower(product_name)), 1, 12),
	quantity,
	unit_price
FROM staging.sales_1nf;
