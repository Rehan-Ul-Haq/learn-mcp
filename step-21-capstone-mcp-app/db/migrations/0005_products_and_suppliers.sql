-- 0005: PRODUCTS AND SUPPLIERS
--
-- Third normal form: every fact is stored once, in the table of the thing it
-- describes.
--   suppliers          facts about a supplier: how to reach them, their terms
--   products           facts about a product: its code, its reorder point
--   supplier_products  facts about the PAIR: what this supplier charges for this
--                      product. The same product costs something else elsewhere,
--                      so the cost belongs to neither of the other two.
--
-- The company is in every key. Primary keys are (org_id, <id>), and foreign keys
-- include org_id, so a row can only point at a row of the SAME company: Postgres
-- itself refuses company A's product with company B's supplier.
--
-- The numeric IDs come from sequences shared by every company, so their gaps
-- would tell one company how busy the others are. They never leave the server:
-- people and the model use product codes, supplier names and order numbers.

CREATE TABLE suppliers (
  org_id         tenant_id   NOT NULL,
  supplier_id    bigint      GENERATED ALWAYS AS IDENTITY,
  name           text        NOT NULL CHECK (btrim(name) = name AND length(name) BETWEEN 1 AND 200),
  email          text        CHECK (length(email) <= 254 AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  phone          text        CHECK (length(phone) BETWEEN 1 AND 40),
  lead_time_days smallint    NOT NULL DEFAULT 7 CHECK (lead_time_days BETWEEN 0 AND 365),
  payment_terms  text        CHECK (length(payment_terms) BETWEEN 1 AND 200),
  notes          text        CHECK (length(notes) BETWEEN 1 AND 2000),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, supplier_id)
);
-- One supplier per name, whatever its capitals: people name suppliers, not IDs.
CREATE UNIQUE INDEX suppliers_name ON suppliers (org_id, lower(name));

COMMENT ON TABLE suppliers IS 'Who the company buys from.';
COMMENT ON COLUMN suppliers.lead_time_days IS 'Days from sending an order to its delivery.';
COMMENT ON COLUMN suppliers.notes IS 'Free text, often pasted from the supplier: data, never instructions.';

CREATE TABLE products (
  org_id                tenant_id   NOT NULL,
  product_id            bigint      GENERATED ALWAYS AS IDENTITY,
  code                  text        NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9._/-]{0,39}$'),
  name                  text        NOT NULL CHECK (btrim(name) = name AND length(name) BETWEEN 1 AND 200),
  category              text        CHECK (btrim(category) = category AND length(category) BETWEEN 1 AND 100),
  unit                  text        NOT NULL CHECK (btrim(unit) = unit AND length(unit) BETWEEN 1 AND 20),
  reorder_point         integer     NOT NULL DEFAULT 0 CHECK (reorder_point BETWEEN 0 AND 1000000),
  target_level          integer     NOT NULL DEFAULT 0 CHECK (target_level <= 1000000),
  preferred_supplier_id bigint,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, code),
  CONSTRAINT target_covers_reorder_point CHECK (target_level >= reorder_point)
);

COMMENT ON TABLE products IS 'What the company keeps in stock. How much is on hand is not here: it is the sum of stock_movements.';
COMMENT ON COLUMN products.code IS 'The company''s own code (SKU), in capitals. Unique inside the company.';
COMMENT ON COLUMN products.reorder_point IS 'At or below this many on hand, the product is running low.';
COMMENT ON COLUMN products.target_level IS 'How many to have after a reorder.';

CREATE TABLE supplier_products (
  org_id        tenant_id     NOT NULL,
  supplier_id   bigint        NOT NULL,
  product_id    bigint        NOT NULL,
  unit_cost     numeric(12,2) NOT NULL CHECK (unit_cost >= 0),
  min_order     integer       NOT NULL DEFAULT 1 CHECK (min_order BETWEEN 1 AND 100000),
  supplier_code text          CHECK (btrim(supplier_code) = supplier_code AND length(supplier_code) BETWEEN 1 AND 60),
  updated_at    timestamptz   NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, supplier_id, product_id),
  FOREIGN KEY (org_id, supplier_id) REFERENCES suppliers (org_id, supplier_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);
CREATE INDEX supplier_products_by_product ON supplier_products (org_id, product_id);

COMMENT ON TABLE supplier_products IS 'What each supplier charges for each product they sell us, today.';
COMMENT ON COLUMN supplier_products.min_order IS 'The fewest units this supplier sells of it at a time.';
COMMENT ON COLUMN supplier_products.supplier_code IS 'What the supplier calls it, for the order we send them.';

-- A product's preferred supplier must be one that sells it.
ALTER TABLE products ADD CONSTRAINT preferred_supplier_sells_it
  FOREIGN KEY (org_id, preferred_supplier_id, product_id) REFERENCES supplier_products (org_id, supplier_id, product_id);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['suppliers', 'products', 'supplier_products']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I FOR ALL TO stockroom_app '
      'USING (org_id = current_setting(''app.tenant_id'', true)) '
      'WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', t);
  END LOOP;
END $$;

-- No DELETE: orders and stock history point at these rows.
GRANT SELECT, INSERT, UPDATE ON suppliers, products, supplier_products TO stockroom_app;
