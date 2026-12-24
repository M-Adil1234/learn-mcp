-- 004: Third normal form (3NF). No non-key column may depend on another
-- non-key column. In public.products, category_name depends on the category,
-- not on the product key, so a rename of a category would repeat across many
-- product rows. Move category names to their own table and point products at
-- it with (org_id, category_id).
CREATE TABLE public.categories (
	org_id text NOT NULL,
	category_id text NOT NULL,
	name text NOT NULL CHECK (length(trim(name)) > 0),
	PRIMARY KEY (org_id, category_id),
	UNIQUE (org_id, name)
);

INSERT INTO public.categories (org_id, category_id, name)
SELECT DISTINCT ON (org_id, lower(category_name))
	org_id,
	'cat_' || substr(md5(lower(category_name)), 1, 12),
	category_name
FROM staging.sales_1nf
ORDER BY org_id, lower(category_name), id;

ALTER TABLE public.products ADD COLUMN category_id text;

UPDATE public.products p
SET category_id = c.category_id
FROM public.categories c
WHERE c.org_id = p.org_id
  AND c.name = p.category_name;

ALTER TABLE public.products ALTER COLUMN category_id SET NOT NULL;

ALTER TABLE public.products
	ADD CONSTRAINT products_category_fk
	FOREIGN KEY (org_id, category_id)
	REFERENCES public.categories (org_id, category_id);

ALTER TABLE public.products DROP COLUMN category_name;
