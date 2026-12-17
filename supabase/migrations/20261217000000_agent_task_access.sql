-- Lets the backend save agent task state with the user's own session (no service-role key needed).
-- Each user can only create, update and delete their own tasks and events. Tasks can only reference
-- the user's own projects and conversations. Applied to Shuno (xmlqetpzsgdignobhijv).
grant insert, update, delete on public.agent_tasks to authenticated;
grant insert, delete on public.task_events to authenticated;

create policy tasks_insert on public.agent_tasks for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and (agent_tasks.project_id is null or exists (
      select 1 from public.projects p where p.id = agent_tasks.project_id and p.user_id = (select auth.uid())))
    and (agent_tasks.conversation_id is null or exists (
      select 1 from public.conversations c where c.id = agent_tasks.conversation_id and c.user_id = (select auth.uid())))
  );
create policy tasks_update on public.agent_tasks for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy tasks_delete on public.agent_tasks for delete to authenticated
  using (user_id = (select auth.uid()));

create policy events_insert on public.task_events for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and (task_events.task_id is null or exists (
      select 1 from public.agent_tasks t where t.id = task_events.task_id and t.user_id = (select auth.uid())))
  );
create policy events_delete on public.task_events for delete to authenticated
  using (user_id = (select auth.uid()));
