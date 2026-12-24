-- 001: The raw, flat sales spreadsheet. One row per order line repeats the
-- customer's name, email and city, and the product's name, category and
-- price. A few rows also put several products and categories in one cell.
CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE staging.flat_sales (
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
	unit_price numeric(12, 2) NOT NULL CHECK (unit_price >= 0)
);

COMMENT ON TABLE staging.flat_sales IS
	'Flat spreadsheet of a year of sales: one row per order line, with customer and product facts repeated.';

INSERT INTO staging.flat_sales
	(org_id, order_id, order_date, customer_name, customer_email, customer_city,
	 product_name, category_name, quantity, unit_price)
VALUES
	('demo-company', 'ORD-1001', '2025-01-08', 'Ayesha Khan', 'ayesha.khan@example.com', 'Karachi', 'Starter Plan', 'Subscriptions', 2, 49.00),
	('demo-company', 'ORD-1001', '2025-01-08', 'Ayesha Khan', 'ayesha.khan@example.com', 'Karachi', 'Analytics Add-on', 'Add-ons', 1, 79.00),
	('demo-company', 'ORD-1002', '2025-01-21', 'Bilal Ahmed', 'bilal.ahmed@example.com', 'Islamabad', 'Pro Plan', 'Subscriptions', 1, 129.00),
	('demo-company', 'ORD-1003', '2025-02-05', 'Sana Tariq', 'sana.tariq@example.com', 'Karachi', 'Starter Plan', 'Subscriptions', 3, 49.00),
	('demo-company', 'ORD-1004', '2025-02-18', 'Usman Ali', 'usman.ali@example.com', 'Lahore', 'Enterprise Plan', 'Subscriptions', 1, 499.00),
	('demo-company', 'ORD-1004', '2025-02-18', 'Usman Ali', 'usman.ali@example.com', 'Lahore', 'Extra Storage 100GB', 'Add-ons', 2, 25.00),
	('demo-company', 'ORD-1005', '2025-03-03', 'Ayesha Khan', 'ayesha.khan@example.com', 'Karachi', 'Onboarding Workshop', 'Services', 1, 350.00),
	('demo-company', 'ORD-1006', '2025-03-19', 'Hina Raza', 'hina.raza@example.com', 'Multan', 'Pro Plan', 'Subscriptions', 2, 129.00),
	('demo-company', 'ORD-1007', '2025-04-09', 'Zain Abbas', 'zain.abbas@example.com', 'Faisalabad', 'Starter Plan', 'Subscriptions', 4, 49.00),
	('demo-company', 'ORD-1007', '2025-04-09', 'Zain Abbas', 'zain.abbas@example.com', 'Faisalabad', 'API Overage Pack', 'Add-ons', 1, 40.00),
	('demo-company', 'ORD-1008', '2025-04-23', 'Bilal Ahmed', 'bilal.ahmed@example.com', 'Islamabad', 'Enterprise Plan', 'Subscriptions', 1, 499.00),
	('demo-company', 'ORD-1009', '2025-05-07', 'Ayesha Khan', 'ayesha.khan@example.com', 'Karachi', 'Pro Plan', 'Subscriptions', 1, 129.00),
	('demo-company', 'ORD-1010', '2025-05-20', 'Sana Tariq', 'sana.tariq@example.com', 'Karachi', 'Priority Support', 'Services', 2, 120.00),
	('demo-company', 'ORD-1011', '2025-06-04', 'Hina Raza', 'hina.raza@example.com', 'Multan', 'Starter Plan', 'Subscriptions', 2, 49.00),
	('demo-company', 'ORD-1012', '2025-06-18', 'Usman Ali', 'usman.ali@example.com', 'Lahore', 'Analytics Add-on', 'Add-ons', 1, 79.00),
	('demo-company', 'ORD-1013', '2025-07-02', 'Ayesha Khan', 'ayesha.khan@example.com', 'Lahore', 'Pro Plan', 'Subscriptions', 1, 149.00),
	('demo-company', 'ORD-1013', '2025-07-02', 'Ayesha Khan', 'ayesha.khan@example.com', 'Lahore', 'Extra Storage 100GB', 'Add-ons', 1, 25.00),
	('demo-company', 'ORD-1014', '2025-07-16', 'Zain Abbas', 'zain.abbas@example.com', 'Faisalabad', 'Onboarding Workshop', 'Services', 1, 350.00),
	('demo-company', 'ORD-1015', '2025-08-06', 'Bilal Ahmed', 'bilal.ahmed@example.com', 'Islamabad', 'Pro Plan', 'Subscriptions', 2, 149.00),
	('demo-company', 'ORD-1016', '2025-08-20', 'Ayesha Khan', 'ayesha.khan@example.com', 'Lahore', 'Enterprise Plan', 'Subscriptions', 1, 499.00),
	('demo-company', 'ORD-1017', '2025-09-03', 'Sana Tariq', 'sana.tariq@example.com', 'Karachi', 'Starter Plan', 'Subscriptions', 1, 49.00),
	('demo-company', 'ORD-1017', '2025-09-03', 'Sana Tariq', 'sana.tariq@example.com', 'Karachi', 'Priority Support', 'Services', 1, 120.00),
	('demo-company', 'ORD-1018', '2025-09-17', 'Hina Raza', 'hina.raza@example.com', 'Multan', 'Pro Plan', 'Subscriptions', 1, 149.00),
	('demo-company', 'ORD-1019', '2025-10-01', 'Usman Ali', 'usman.ali@example.com', 'Lahore', 'Enterprise Plan', 'Subscriptions', 1, 499.00),
	('demo-company', 'ORD-1020', '2025-10-15', 'Ayesha Khan', 'ayesha.khan@example.com', 'Lahore', 'Starter Plan, Analytics Add-on', 'Subscriptions, Add-ons', 1, 99.00),
	('demo-company', 'ORD-1021', '2025-11-05', 'Bilal Ahmed', 'bilal.ahmed@example.com', 'Islamabad', 'Pro Plan, Priority Support', 'Subscriptions, Services', 1, 229.00),
	('demo-company', 'ORD-1022', '2025-11-19', 'Zain Abbas', 'zain.abbas@example.com', 'Faisalabad', 'API Overage Pack', 'Add-ons', 2, 40.00),
	('demo-company', 'ORD-1023', '2025-12-03', 'Sana Tariq', 'sana.tariq@example.com', 'Karachi', 'Pro Plan', 'Subscriptions', 1, 149.00),
	('demo-company', 'ORD-1024', '2025-12-10', 'Hina Raza', 'hina.raza@example.com', 'Multan', 'Priority Support', 'Services', 1, 120.00),
	('demo-company', 'ORD-1025', '2025-12-17', 'Ayesha Khan', 'ayesha.khan@example.com', 'Lahore', 'Extra Storage 100GB', 'Add-ons', 3, 25.00),
	('demo-company', 'ORD-1026', '2025-12-20', 'Usman Ali', 'usman.ali@example.com', 'Lahore', 'Starter Plan, Extra Storage 100GB', 'Subscriptions, Add-ons', 1, 69.00);
