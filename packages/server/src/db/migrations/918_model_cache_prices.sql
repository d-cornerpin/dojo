-- The price of a cached token read and written, per million tokens, per model; NULL means "not known:
-- use the multiple of the input price". price_set_by_owner marks that the owner typed this row's price.
ALTER TABLE models ADD COLUMN cache_read_cost_per_m REAL;
ALTER TABLE models ADD COLUMN cache_write_cost_per_m REAL;
ALTER TABLE models ADD COLUMN price_set_by_owner INTEGER NOT NULL DEFAULT 0;
ALTER TABLE models ADD COLUMN cache_write_1h_cost_per_m REAL;
