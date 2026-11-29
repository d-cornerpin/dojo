-- Summaries are kept as written: the record of their model check and the spans it held back go.
DROP TABLE IF EXISTS summary_checks;
DELETE FROM healer_state WHERE scope = 'writer_wait.check-failed';
