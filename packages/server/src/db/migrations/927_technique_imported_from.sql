-- The one mark that a technique came from outside the Dojo. Only an import writes a v1 row by 'import',
-- so earlier imports keep their mark.
ALTER TABLE techniques ADD COLUMN imported_from TEXT;
UPDATE techniques SET imported_from = 'imported' WHERE imported_from IS NULL AND id IN (SELECT technique_id FROM technique_versions WHERE version_number = 1 AND changed_by = 'import');
