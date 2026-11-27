-- A paused agent's card carried over by 901 gets the words its site writes now: Reset in the orb menu, not a detail page.
-- REQUIRES-COLUMN: healer_state.value
UPDATE healer_state SET value = replace(value, 'or resume it from its detail page.', 'or open its chat and press Reset in the orb menu.')
 WHERE scope = 'owner_told' AND key LIKE 'paused:%';
