-- JARVIS initial schema (applied to Supabase project "Shuno", ref xmlqetpzsgdignobhijv).
-- Free-tier friendly: compact binary payloads, capped sizes, minimal indexes.
-- Writes to agent_tasks, task_events, usage_metrics and connected_accounts happen server-side
-- with the service role key. Clients get read access only (plus delete for connected_accounts).
-- Grants are scoped to JARVIS tables so other apps sharing this project are untouched.

create or replace function public.set_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at = now();
  return new;
end $$;

create table public.user_profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text check (char_length(display_name) <= 80),
  created_at timestamptz not null default now()
);

create table public.user_settings (
  user_id uuid primary key references auth.users (id) on delete cascade,
  primary_provider text not null default 'gemini' check (primary_provider in ('gemini', 'groq')),
  primary_model text not null default 'gemini-2.5-flash' check (char_length(primary_model) <= 80),
  fallback_provider text default 'groq' check (fallback_provider in ('gemini', 'groq')),
  fallback_model text default 'llama-3.3-70b-versatile' check (char_length(fallback_model) <= 80),
  agent_mode_default boolean not null default false,
  -- Destructive actions always require approval, regardless of this flag.
  require_approval boolean not null default true,
  max_task_retries smallint not null default 3 check (max_task_retries between 0 and 10),
  thresholds jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  repo_full_name text check (char_length(repo_full_name) <= 140),
  vercel_project_id text check (char_length(vercel_project_id) <= 100),
  supabase_project_ref text check (char_length(supabase_project_ref) <= 40),
  status text not null default 'active' check (status in ('active', 'archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, name)
);

create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid references public.projects (id) on delete set null,
  title text not null default 'New conversation' check (char_length(title) <= 120),
  model text check (char_length(model) <= 80),
  -- Compact rolling summary (CBOR/MessagePack, optionally deflated). codec: 0 raw, 1 deflate.
  summary bytea check (octet_length(summary) <= 16384),
  summary_codec smallint not null default 0,
  message_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index conversations_user_updated_idx on public.conversations (user_id, updated_at desc);
create index conversations_project_idx on public.conversations (project_id) where project_id is not null;

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('user', 'assistant', 'system', 'tool')),
  content text not null check (char_length(content) <= 100000),
  provider text check (char_length(provider) <= 20),
  tokens_in integer check (tokens_in >= 0),
  tokens_out integer check (tokens_out >= 0),
  created_at timestamptz not null default now()
);
create index messages_conversation_idx on public.messages (conversation_id, created_at);

create table public.compact_memories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  layer text not null check (layer in ('core', 'archive')),
  conversation_id uuid references public.conversations (id) on delete set null,
  -- 16-byte hash of the normalized fact, used for deduplication.
  fact_hash bytea not null check (octet_length(fact_hash) = 16),
  payload bytea not null check (octet_length(payload) <= 8192),
  codec smallint not null default 0,
  tags text[] not null default '{}',
  importance smallint not null default 3 check (importance between 1 and 5),
  superseded_by uuid references public.compact_memories (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, layer, fact_hash)
);
create index compact_memories_tags_idx on public.compact_memories using gin (tags);
create index compact_memories_user_layer_idx on public.compact_memories (user_id, layer, importance desc)
  where superseded_by is null;

create table public.project_memories (
  project_id uuid primary key references public.projects (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  payload bytea not null check (octet_length(payload) <= 65536),
  codec smallint not null default 0,
  version integer not null default 1,
  updated_at timestamptz not null default now()
);
create index project_memories_user_idx on public.project_memories (user_id);

create table public.connected_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null check (provider in ('github', 'vercel', 'supabase')),
  external_id text check (char_length(external_id) <= 100),
  scopes text[] not null default '{}',
  -- Encrypted by the backend (AES-GCM). Never readable by clients, see grants below.
  token_ciphertext bytea not null,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, provider)
);

create table public.agent_tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid references public.projects (id) on delete set null,
  conversation_id uuid references public.conversations (id) on delete set null,
  goal text not null check (char_length(goal) <= 4000),
  status text not null default 'planning'
    check (status in ('planning', 'awaiting_approval', 'running', 'succeeded', 'failed', 'cancelled')),
  plan jsonb,
  retry_count smallint not null default 0,
  max_retries smallint not null default 3,
  result_summary text check (char_length(result_summary) <= 2000),
  error_summary text check (char_length(error_summary) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz
);
create index agent_tasks_user_created_idx on public.agent_tasks (user_id, created_at desc);
create index agent_tasks_active_idx on public.agent_tasks (user_id)
  where status in ('planning', 'awaiting_approval', 'running');

-- task_id is null for account-level audit events (connect/disconnect, approvals of destructive actions).
create table public.task_events (
  id bigint generated always as identity primary key,
  task_id uuid references public.agent_tasks (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (char_length(kind) <= 40),
  summary text not null check (char_length(summary) <= 500),
  created_at timestamptz not null default now()
);
create index task_events_task_idx on public.task_events (task_id, id);
create index task_events_user_idx on public.task_events (user_id, created_at desc);

create table public.usage_metrics (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null default current_date,
  metric text not null check (char_length(metric) between 1 and 40),
  value bigint not null default 0,
  primary key (user_id, day, metric)
);

create trigger user_settings_updated before update on public.user_settings
  for each row execute function public.set_updated_at();
create trigger projects_updated before update on public.projects
  for each row execute function public.set_updated_at();
create trigger conversations_updated before update on public.conversations
  for each row execute function public.set_updated_at();
create trigger compact_memories_updated before update on public.compact_memories
  for each row execute function public.set_updated_at();
create trigger project_memories_updated before update on public.project_memories
  for each row execute function public.set_updated_at();
create trigger agent_tasks_updated before update on public.agent_tasks
  for each row execute function public.set_updated_at();

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.user_profiles (id) values (new.id) on conflict do nothing;
  insert into public.user_settings (user_id) values (new.id) on conflict do nothing;
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.bump_usage(p_user uuid, p_metric text, p_amount bigint default 1)
returns void language sql security definer set search_path = '' as $$
  insert into public.usage_metrics (user_id, day, metric, value)
  values (p_user, current_date, p_metric, p_amount)
  on conflict (user_id, day, metric)
  do update set value = public.usage_metrics.value + excluded.value;
$$;

create or replace function public.cleanup_old_records()
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.task_events e
    using public.agent_tasks t
    where e.task_id = t.id and t.finished_at is not null and t.finished_at < now() - interval '30 days';
  delete from public.task_events where task_id is null and created_at < now() - interval '90 days';
  delete from public.usage_metrics where day < current_date - 90;
end $$;

revoke all on function public.bump_usage(uuid, text, bigint) from public, anon, authenticated;
revoke all on function public.cleanup_old_records() from public, anon, authenticated;
grant execute on function public.bump_usage(uuid, text, bigint) to service_role;
grant execute on function public.cleanup_old_records() to service_role;

alter table public.user_profiles enable row level security;
alter table public.user_settings enable row level security;
alter table public.projects enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.compact_memories enable row level security;
alter table public.project_memories enable row level security;
alter table public.connected_accounts enable row level security;
alter table public.agent_tasks enable row level security;
alter table public.task_events enable row level security;
alter table public.usage_metrics enable row level security;

create policy profiles_select on public.user_profiles for select to authenticated
  using (id = (select auth.uid()));
create policy profiles_update on public.user_profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy settings_select on public.user_settings for select to authenticated
  using (user_id = (select auth.uid()));
create policy settings_update on public.user_settings for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create policy projects_own on public.projects for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create policy conversations_own on public.conversations for all to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and (conversations.project_id is null or exists (
      select 1 from public.projects p
      where p.id = conversations.project_id and p.user_id = (select auth.uid())))
  );

create policy messages_own on public.messages for all to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.conversations c
      where c.id = messages.conversation_id and c.user_id = (select auth.uid()))
  );

create policy memories_own on public.compact_memories for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create policy project_memories_own on public.project_memories for all to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.projects p
      where p.id = project_memories.project_id and p.user_id = (select auth.uid()))
  );

create policy accounts_select on public.connected_accounts for select to authenticated
  using (user_id = (select auth.uid()));
create policy accounts_delete on public.connected_accounts for delete to authenticated
  using (user_id = (select auth.uid()));

create policy tasks_select on public.agent_tasks for select to authenticated
  using (user_id = (select auth.uid()));
create policy events_select on public.task_events for select to authenticated
  using (user_id = (select auth.uid()));
create policy usage_select on public.usage_metrics for select to authenticated
  using (user_id = (select auth.uid()));

-- Scoped to JARVIS tables only so other apps in this project are untouched.
revoke all on public.user_profiles, public.user_settings, public.projects, public.conversations,
  public.messages, public.compact_memories, public.project_memories, public.connected_accounts,
  public.agent_tasks, public.task_events, public.usage_metrics from anon;

revoke insert, update, delete on public.agent_tasks, public.task_events, public.usage_metrics from authenticated;
revoke insert, update, delete on public.user_profiles from authenticated;
grant update (display_name) on public.user_profiles to authenticated;
revoke insert, delete on public.user_settings from authenticated;

-- Clients may list connected accounts but never read the encrypted token.
revoke all on public.connected_accounts from authenticated;
grant select (id, user_id, provider, external_id, scopes, expires_at, created_at)
  on public.connected_accounts to authenticated;
grant delete on public.connected_accounts to authenticated;
