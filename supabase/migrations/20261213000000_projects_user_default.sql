-- Lets the app create a project without sending user_id; the database fills in the signed-in user.
-- Row Level Security still requires user_id = auth.uid(), so a user can never create rows for someone else.
alter table public.projects alter column user_id set default auth.uid();
