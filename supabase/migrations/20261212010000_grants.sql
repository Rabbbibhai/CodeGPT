-- Explicit table grants. This Supabase project does not auto-grant privileges on new public tables,
-- so without these every request failed with "permission denied for table ...".
-- Applied to Shuno (xmlqetpzsgdignobhijv). Scoped to JARVIS tables only.
grant usage on schema public to authenticated, service_role;

-- Logged-in users: access mirrors the RLS policies.
grant select, insert, update, delete on public.projects, public.conversations, public.messages,
  public.compact_memories, public.project_memories to authenticated;
grant select on public.user_profiles to authenticated;
grant select, update on public.user_settings to authenticated;
grant select on public.agent_tasks, public.task_events, public.usage_metrics to authenticated;
grant select (id, user_id, provider, external_id, scopes, expires_at, created_at)
  on public.connected_accounts to authenticated;

-- Backend service role (bypasses RLS, still needs table privileges).
grant select, insert, update, delete on public.user_profiles, public.user_settings, public.projects,
  public.conversations, public.messages, public.compact_memories, public.project_memories,
  public.connected_accounts, public.agent_tasks, public.task_events, public.usage_metrics to service_role;
grant usage, select on sequence public.task_events_id_seq to service_role;
