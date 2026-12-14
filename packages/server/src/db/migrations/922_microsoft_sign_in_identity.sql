-- Who a Microsoft sign-in belongs to: the Graph user id and the tenant that issued it. Old rows read
-- NULL and gain the pair at their next token refresh.
ALTER TABLE microsoft_accounts ADD COLUMN graph_user_id TEXT;
ALTER TABLE microsoft_accounts ADD COLUMN tenant_id TEXT;
