-- Claude 5 and GPT-5 rows were stored without the thinking ability; a stored set is not probed again.
UPDATE models SET capabilities = json_insert(capabilities, '$[#]', 'thinking'), updated_at = datetime('now')
WHERE json_valid(capabilities) AND capabilities LIKE '%"tools"%' AND capabilities NOT LIKE '%"thinking"%'
  AND (
    (provider_id IN (SELECT id FROM providers WHERE type = 'anthropic') AND api_model_id LIKE 'claude-%' AND api_model_id NOT LIKE 'claude-3%')
    OR (provider_id IN (SELECT id FROM providers WHERE type = 'openai') AND api_model_id LIKE '%gpt-5%')
  );

-- The Claude subscription's three rows were given one guessed price per family. No list prices them, so
-- the guess goes and the Models page says the price is not set. A price the owner typed stays.
UPDATE models SET input_cost_per_m = NULL, output_cost_per_m = NULL, updated_at = datetime('now')
WHERE api_model_id IN ('opus', 'sonnet', 'haiku') AND price_set_by_owner = 0
  AND (input_cost_per_m, output_cost_per_m) IN (VALUES (15.0, 75.0), (3.0, 15.0), (0.80, 4.0))
  AND provider_id IN (SELECT id FROM providers WHERE type = 'anthropic');
