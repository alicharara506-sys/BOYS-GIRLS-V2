-- Rules and starting data carried over from the former Supabase migrations.

-- The storefront re-reads the catalog when this marker changes (replaces Supabase Realtime + triggers).
CREATE TABLE "catalog_revision" (
    "id" INTEGER NOT NULL PRIMARY KEY CHECK ("id" = 1),
    "updated_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
INSERT INTO "catalog_revision" ("id") VALUES (1);
CREATE TRIGGER "products_bump_ins" AFTER INSERT ON "products" BEGIN UPDATE "catalog_revision" SET "updated_at" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE "id" = 1; END;
CREATE TRIGGER "products_bump_upd" AFTER UPDATE ON "products" BEGIN UPDATE "catalog_revision" SET "updated_at" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE "id" = 1; END;
CREATE TRIGGER "products_bump_del" AFTER DELETE ON "products" BEGIN UPDATE "catalog_revision" SET "updated_at" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE "id" = 1; END;
CREATE TRIGGER "variants_bump_ins" AFTER INSERT ON "product_variants" BEGIN UPDATE "catalog_revision" SET "updated_at" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE "id" = 1; END;
CREATE TRIGGER "variants_bump_upd" AFTER UPDATE ON "product_variants" BEGIN UPDATE "catalog_revision" SET "updated_at" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE "id" = 1; END;
CREATE TRIGGER "variants_bump_del" AFTER DELETE ON "product_variants" BEGIN UPDATE "catalog_revision" SET "updated_at" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE "id" = 1; END;
CREATE TRIGGER "colors_bump_ins" AFTER INSERT ON "product_colors" BEGIN UPDATE "catalog_revision" SET "updated_at" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE "id" = 1; END;
CREATE TRIGGER "colors_bump_upd" AFTER UPDATE ON "product_colors" BEGIN UPDATE "catalog_revision" SET "updated_at" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE "id" = 1; END;
CREATE TRIGGER "colors_bump_del" AFTER DELETE ON "product_colors" BEGIN UPDATE "catalog_revision" SET "updated_at" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE "id" = 1; END;

-- At most one open cash drawer.
CREATE UNIQUE INDEX "one_open_drawer" ON "drawers" ((1)) WHERE "closed_at" IS NULL;

-- Starting data.
INSERT INTO "shops" ("id", "name", "updated_at") VALUES (lower(hex(randomblob(16))), 'Boys & Girlz', CURRENT_TIMESTAMP);
INSERT INTO "categories" ("id", "name", "name_ar", "slug", "shop_id", "updated_at")
SELECT lower(hex(randomblob(16))), v.column1, v.column2, lower(v.column1), s."id", CURRENT_TIMESTAMP
FROM "shops" s, (VALUES ('Tops', 'بلوزات'), ('Bottoms', 'بناطيل'), ('Dresses', 'فساتين'), ('Outerwear', 'ملابس خارجية'),
  ('Accessories', 'إكسسوارات'), ('Sets', 'أطقم'), ('Sleepwear', 'ملابس نوم'), ('Toys', 'ألعاب')) v
WHERE s."name" = 'Boys & Girlz';
INSERT INTO "accounts" ("code", "name", "type", "updated_at") VALUES
('1000','Cash on hand','asset',CURRENT_TIMESTAMP),('1020','Whish wallet','asset',CURRENT_TIMESTAMP),
('1100','Accounts receivable / COD','asset',CURRENT_TIMESTAMP),('1200','Inventory asset','asset',CURRENT_TIMESTAMP),
('2000','Accounts payable','liability',CURRENT_TIMESTAMP),('2100','Tax payable','liability',CURRENT_TIMESTAMP),
('2200','Store credit liability','liability',CURRENT_TIMESTAMP),('2210','Gift card liability','liability',CURRENT_TIMESTAMP),
('3000','Owner equity / opening balances','equity',CURRENT_TIMESTAMP),('4000','POS sales','income',CURRENT_TIMESTAMP),
('4010','Online sales','income',CURRENT_TIMESTAMP),('4020','Shipping income','income',CURRENT_TIMESTAMP),
('4090','Sales returns','contra-income',CURRENT_TIMESTAMP),('5000','Cost of goods sold','expense',CURRENT_TIMESTAMP),
('5010','Stock loss / adjustments','expense',CURRENT_TIMESTAMP),('5100','Rent','expense',CURRENT_TIMESTAMP),
('5110','Salaries','expense',CURRENT_TIMESTAMP),('5120','Utilities','expense',CURRENT_TIMESTAMP),
('5130','Marketing','expense',CURRENT_TIMESTAMP),('5140','Supplies','expense',CURRENT_TIMESTAMP),
('5190','Other expenses','expense',CURRENT_TIMESTAMP),('5200','Cash variance','expense',CURRENT_TIMESTAMP);
