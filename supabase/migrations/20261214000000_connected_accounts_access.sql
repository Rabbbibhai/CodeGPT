-- Third-party tokens (GitHub now; Vercel and Supabase later) are stored AES-256-GCM encrypted.
-- The key (TOKEN_ENCRYPTION_KEY) exists only in the backend environment, so the stored blob is
-- useless without it. This lets the backend read and write a user's own row with the user's own
-- session, with no service-role key and no way to touch anyone else's row.
-- Applied to Shuno (xmlqetpzsgdignobhijv).
grant insert, update on public.connected_accounts to authenticated;
grant select (token_ciphertext) on public.connected_accounts to authenticated;

create policy accounts_insert on public.connected_accounts for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy accounts_update on public.connected_accounts for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
