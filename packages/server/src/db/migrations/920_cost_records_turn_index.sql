-- A run's cost is the sum of the cost rows of its turns. Old rows keep a NULL turn: a run before this shows no cost.
CREATE INDEX IF NOT EXISTS idx_cost_records_turn ON cost_records(agent_id, turn_number);
