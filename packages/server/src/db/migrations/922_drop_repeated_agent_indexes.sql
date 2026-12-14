-- Both are the leading column of a composite the same reads already use (`ix_msg_agent_seq` on
-- messages, migration 171's `idx_audit_log_agent_created` on audit_log), so each one costs a write
-- on every row of the two busiest tables and answers no read the other does not.
DROP INDEX IF EXISTS idx_messages_agent_id;
DROP INDEX IF EXISTS idx_audit_log_agent_id;
