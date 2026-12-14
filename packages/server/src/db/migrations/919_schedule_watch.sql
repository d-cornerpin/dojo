-- A schedule's watch: what starts its runs besides the clock, and what it last saw. Old rows read NULL: a clock schedule.
ALTER TABLE work ADD COLUMN watch_json TEXT;
ALTER TABLE work ADD COLUMN watch_seen TEXT;
