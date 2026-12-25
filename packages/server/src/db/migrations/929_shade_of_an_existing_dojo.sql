-- A Dojo that finished setup keeps its light look: Daylight, unless it already names one of the two shades.
-- A new one gets no row, and the dashboard's own default shows.
INSERT INTO config (key, value) SELECT 'theme', 'daylight'
WHERE EXISTS (SELECT 1 FROM config WHERE key = 'setup_completed' AND value = 'true')
ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
WHERE config.value NOT IN ('midnight', 'daylight');
