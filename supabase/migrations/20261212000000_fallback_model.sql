-- Fallback provider is Groq, serving openai/gpt-oss-120b. Applied to Shuno (xmlqetpzsgdignobhijv).
alter table public.user_settings alter column fallback_model set default 'openai/gpt-oss-120b';
update public.user_settings set fallback_model = 'openai/gpt-oss-120b' where fallback_model = 'llama-3.3-70b-versatile';
