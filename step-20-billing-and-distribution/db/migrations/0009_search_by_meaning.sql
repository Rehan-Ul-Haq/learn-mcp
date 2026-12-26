-- 0009: SEARCH BY MEANING: policy passages and product descriptions, with embeddings
--
-- An embedding is a list of numbers a model makes from a text, so that texts
-- with similar meaning get similar numbers (book lesson 19.13). pgvector, a
-- Postgres extension, adds the column type that stores them, vector(n), and
-- the operator that compares them, <=> (cosine distance: 0 is the same
-- direction, so the same meaning; 1 is unrelated).
--
-- They live in the same database as the sales data, under the same forced
-- row-level security, so search adds no new way to see another company's rows.
--
-- This file creates the places for embeddings and leaves them empty. SQL
-- can't call the model: `npm run embed` fills them in.

CREATE EXTENSION IF NOT EXISTS vector;

-- Migration 0007 stopped new functions being callable by everyone, and <=>
-- is a function underneath. Whether that reaches pgvector depends on who owns
-- its functions: when Postgres installs it as a superuser, everyone can still
-- call them and this loop does nothing. When it belongs to neondb_owner, the
-- connector would get "permission denied for function cosine_distance", so it
-- is granted pgvector's own functions, and no others.
DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure
      FROM pg_proc      AS p
      JOIN pg_depend    AS d ON d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
      JOIN pg_extension AS e ON d.refclassid = 'pg_extension'::regclass AND d.refobjid = e.oid
     WHERE e.extname = 'vector'
       AND p.prokind = 'f'
       AND NOT has_function_privilege('stockroom_app', p.oid, 'EXECUTE')
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO stockroom_app', f);
  END LOOP;
END $$;

-- One row per document, such as a company's discount rules.
CREATE TABLE policy_documents (
  org_id      tenant_id   NOT NULL,
  -- A short name, the same every time the document is loaded: 'discounts'.
  document_id text        NOT NULL CHECK (document_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(document_id) <= 64),
  title       text        NOT NULL CHECK (btrim(title) <> '' AND length(title) <= 200),
  -- The file the rules came from, so a person can open it and check a citation.
  file        text        NOT NULL CHECK (btrim(file) <> '' AND length(file) <= 200),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

-- One row per rule: the piece a search finds and an answer cites.
--
-- The company and the embedding are in the same row on purpose. With the
-- embeddings in a table of their own, a vector index would pick its nearest
-- rows from every company first and filter by company afterwards, and one
-- company's search would come back short (book lesson 19.13).
CREATE TABLE policy_passages (
  org_id          tenant_id    NOT NULL,
  document_id     text         NOT NULL,
  -- The rule's line number in the file: the second half of a citation.
  line            integer      NOT NULL CHECK (line >= 1),
  content         text         NOT NULL CHECK (btrim(content) <> '' AND length(content) <= 1000),
  -- 1,024 numbers, because that is what bge-m3 makes. Postgres refuses any
  -- other length.
  embedding       vector(1024) NOT NULL,
  -- The model that made the embedding. Two models' numbers can't be compared,
  -- even at the same length, so a search reads only its own model's rows.
  embedding_model text         NOT NULL CHECK (btrim(embedding_model) <> ''),
  PRIMARY KEY (org_id, document_id, line),
  -- The document must exist, in the same company. Deleting a document deletes
  -- its passages, so replacing one can't leave old rules behind to be cited.
  FOREIGN KEY (org_id, document_id) REFERENCES policy_documents (org_id, document_id) ON DELETE CASCADE
);

-- No vector index yet. With a dozen passages per company, Postgres compares
-- them all, which is exact and fast. An HNSW index is worth adding when there
-- are many thousands.

-- Products are found by what they are for, so each gets one plain sentence.
-- All three are optional: a product with no description is simply not found
-- by meaning.
ALTER TABLE products
  ADD COLUMN description           text CHECK (btrim(description) <> '' AND length(description) <= 500),
  ADD COLUMN description_embedding vector(1024),
  ADD COLUMN description_model     text CHECK (btrim(description_model) <> ''),
  -- An embedding always says which model made it, and is always of a description.
  ADD CONSTRAINT products_embedding_has_model CHECK ((description_embedding IS NULL) = (description_model IS NULL)),
  ADD CONSTRAINT products_embedding_has_text  CHECK (description_embedding IS NULL OR description IS NOT NULL);

-- One sentence per sample product, in the words a customer would use rather
-- than the product's name. No prices: they change, and list_price has them.
--
-- Matched by name in every company, not only the demo ones: db:seed copied
-- these products into real companies before this column existed, and those
-- copies need the same sentence.
UPDATE products AS p
   SET description = d.description
  FROM (VALUES
    -- Indus Traders
    ('Banaspati Ghee 1kg',       'Solid vegetable fat for frying, for parathas and for making traditional sweets.'),
    ('Basmati Rice 5kg',         'Long, fragrant white rice for pulao, biryani and special meals.'),
    ('Biryani Masala 50g',       'A ready-mixed spice blend that seasons a pot of biryani without measuring each spice.'),
    ('Black Tea 950g',           'Strong loose-leaf tea for making milky chai for a family, an office or a canteen.'),
    ('Canola Oil 5L',            'A light, mild cooking oil, low in saturated fat, for everyday frying and baking.'),
    ('Chakki Atta 10kg',         'Stone-ground whole wheat flour for making roti and chapati at home.'),
    ('Daal Chana 1kg',           'Split chickpeas, a filling source of plant protein for daal, halwa and snacks.'),
    ('Daal Masoor 1kg',          'Red lentils that cook quickly into a soft, light daal rich in protein.'),
    ('Dishwashing Liquid 500ml', 'Liquid soap that cuts grease from pots, pans and plates when washing up by hand.'),
    ('Green Tea 30 bags',        'Light, unsweetened tea in single bags, a low-calorie hot drink after a meal.'),
    ('Iodized Salt 800g',        'Fine table salt with added iodine for everyday cooking and good thyroid health.'),
    ('Laundry Powder 1kg',       'Detergent that removes dirt and stains from clothes, in a machine or a bucket.'),
    ('Mango Juice 1L',           'A sweet, ready-to-drink fruit juice that children enjoy, served chilled.'),
    ('Red Chilli Powder 200g',   'Ground red chillies that add heat and colour to curries and marinades.'),
    ('Saffron 1g',               'A costly, fragrant spice that gives rice and desserts a golden colour, used a few threads at a time.'),
    ('Sella Rice 5kg',           'Parboiled rice whose grains stay firm and separate, suited to cooking for large gatherings.'),
    ('Sugar 1kg',                'White granulated sugar for sweetening tea, baking and desserts.'),
    ('Sunflower Oil 5L',         'A light vegetable oil, high in vitamin E, for deep frying and everyday cooking.'),
    ('Turmeric Powder 200g',     'A ground yellow spice that gives curries their colour and an earthy flavour.'),
    -- Margalla Supplies
    ('A4 Paper Ream',            'Plain white sheets for office printers and photocopiers.'),
    ('Ball Pens (box of 50)',    'A bulk box of everyday pens for staff, classrooms and reception desks.'),
    ('Box Files (pack of 10)',   'Sturdy boxes for storing and organizing invoices, contracts and other papers on a shelf.'),
    ('Stapler',                  'A desk tool that fastens loose sheets of paper together.'),
    ('Whiteboard Markers (12)',  'Dry-erase markers in a pack, for meeting rooms and teaching, that wipe off a board cleanly.')
  ) AS d(name, description)
 WHERE p.name = d.name;

-- Stop here if a sample product was missed (a name spelled differently above,
-- say). The runner then undoes the whole file. A dedicated database holds no
-- demo companies, so there this checks nothing.
DO $$
DECLARE
  missed text;
BEGIN
  SELECT string_agg(name, ', ' ORDER BY name) INTO missed
    FROM products WHERE org_id LIKE 'demo\_%' AND description IS NULL;
  IF missed IS NOT NULL THEN
    RAISE EXCEPTION 'These sample products have no description: %', missed;
  END IF;
END $$;

-- What describe_schema tells the model about the new columns (as in 0005).
COMMENT ON TABLE policy_documents IS
  'The company''s policy documents, such as discounts and returns: one row per document. Its rules are in policy_passages.';
COMMENT ON TABLE policy_passages IS
  'One row per policy rule, with its embedding, so a rule can be found by meaning and cited by document and line.';
COMMENT ON COLUMN policy_passages.line IS
  'The rule''s line number in the document''s file.';
COMMENT ON COLUMN policy_passages.embedding_model IS
  'The model that made the embedding. Embeddings from different models can''t be compared.';
COMMENT ON COLUMN products.description IS
  'What the product is for, in one plain sentence. Searched by meaning.';
COMMENT ON COLUMN products.description_embedding IS
  'The description as 1,024 numbers, for search by meaning. Empty until npm run embed has run.';
COMMENT ON COLUMN products.description_model IS
  'The model that made description_embedding.';

-- The same rule as every other company table (0007): the connector sees and
-- writes only rows of the company set for this transaction, and with no
-- company set it sees none. FORCE applies it to the table's owner too.
-- (products has had its policy since 0007. Policies cover whole rows, so its
-- new columns are already protected.)
ALTER TABLE policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON policy_documents FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_passages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON policy_passages FOR ALL TO stockroom_app
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Only what the tools need. Replacing a document deletes its row and inserts
-- the new one with its rules. The old rules go through the foreign key, so
-- the connector needs no DELETE on policy_passages, and nothing is updated in
-- place. The connector can still only read products.
GRANT SELECT, INSERT, DELETE ON policy_documents TO stockroom_app;
GRANT SELECT, INSERT ON policy_passages TO stockroom_app;
