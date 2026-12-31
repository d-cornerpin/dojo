-- The date an earlier feature kept on each conversation: nothing reads or writes it.
ALTER TABLE conversations DROP COLUMN last_affinity_promo_at;
