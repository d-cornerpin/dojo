-- In every agent's stored permissions, the tool group name "Google Tasks" becomes "Microsoft To Do".
-- Nothing else changes.

UPDATE agents
SET permissions = json_replace(
      permissions,
      '$.grants.tools.categories',
      (SELECT json_group_array(
                 CASE WHEN value = 'Google Tasks' THEN 'Microsoft To Do' ELSE value END
               )
         FROM json_each(
           CASE WHEN json_valid(agents.permissions) THEN agents.permissions ELSE '{}' END,
           '$.grants.tools.categories'
         )
      )
    )
WHERE json_type(CASE WHEN json_valid(permissions) THEN permissions ELSE '{}' END, '$.grants.tools.categories') = 'array'
  AND EXISTS (
        SELECT 1 FROM json_each(
          CASE WHEN json_valid(agents.permissions) THEN agents.permissions ELSE '{}' END,
          '$.grants.tools.categories'
        )
        WHERE value = 'Google Tasks'
      );
