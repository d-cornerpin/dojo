-- In every agent's stored permissions, the Microsoft Contacts tool group takes its new name. Nothing else changes.
UPDATE agents
SET permissions = replace(permissions,
  '"Microsoft Contacts (read-only escape hatch into the Microsoft directory)"',
  '"Microsoft Contacts (the Microsoft directory: read and change)"')
WHERE instr(permissions, '"Microsoft Contacts (read-only escape hatch into the Microsoft directory)"') > 0;
