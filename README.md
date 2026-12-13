# JARVIS

Personal AI coding and development agent for Android.

> **Status: Stage 3 of 9.** Only what is listed under "Verified" or "Written, untested" exists. Nothing else is claimed to work.

## Layout

| Path | Contents |
|---|---|
| `android/` | Kotlin + Jetpack Compose + Material 3 app (MVVM) |
| `backend/` | Next.js (TypeScript) API for Vercel Hobby |
| `supabase/migrations/` | Postgres schema, grants and Row Level Security |
| `.github/workflows/` | CI that builds the debug APK |

## Stage status

| Stage | Scope | State |
|---|---|---|
| 1 | App shell, navigation, theme, Supabase auth, DB schema + RLS, backend skeleton, APK workflow | **Verified** |
| 2 | Chat, Gemini + Groq router, streaming, history | **Verified** (Gemini primary, Groq fallback, saving, streaming, history) |
| 3 | Compact memory engine | Backend **verified** (core memories extracted, stored and summarized in the database). Retrieval into replies and the Memory/Projects screens are **written, untested** |
| 4 | GitHub integration | Not started |
| 5 | Agent mode + Actions engine | Not started |
| 6 | Vercel + Supabase integrations | Not started |
| 7 | Usage monitoring, caching, hardening | Not started |
| 8-9 | Full test pass, release build | Not started |

### Stage 3: how memory works

- **Three layers.** Core (user preferences, at most 30), per-project memory (one blob per project), and an archive of conversation facts (at most 400) with a rolling summary per conversation.
- **Compact storage.** MessagePack, deflate-compressed when that saves space. Identical facts are deduplicated by hash. A newer fact on the same subject supersedes the older one.
- **Retrieval.** Each chat request loads core memory, the memory of a project mentioned by name, and a few archive notes matched by keyword (GIN-indexed tags). The whole archive is never sent.
- **Extraction.** Every 6 messages, or immediately on phrases like "remember that" or "from now on", a cheaper model (`gemini-2.5-flash-lite`, fallback `gpt-oss-20b`) summarizes and extracts facts. It runs after the reply is delivered.
- **Safety.** Text that looks like an API key, token or password is stripped before extraction and rejected before saving. Memory is per-user under Row Level Security.
- **Control.** The Memory screen lists, edits and deletes core and archive memories. The Projects screen creates, renames and deletes projects, shows each project's memory, and can clear it.
- **Not stored in memory:** source code. Memory keeps file paths and repo names; the code lives in GitHub.

### Not yet built from the Chat spec

File and image attachments, voice input, the model selector UI (AI Models screen), the Agent Mode toggle, and token usage totals. Token counts are stored per message; daily totals need the service-role key (Stage 7).

## Setup

### 1. Supabase
1. Create or choose a Supabase project.
2. Run the files in `supabase/migrations/` in order (SQL editor or `supabase db push`). This project does not auto-grant table access, so the grants migration is required.
3. Auth: enable the Email provider. Disable "Confirm email" for instant sign-in while testing.
4. Copy the project URL and the **anon** key. The anon key is safe in the app; the **service role** key is not.

> JARVIS shares the project's auth users with any other app in the same Supabase project.

### 2. Backend (Vercel)
1. Import this repo into Vercel and set **Root Directory** to `backend`.
2. Add the variables from `backend/.env.example` in the dashboard. Mark keys as **Sensitive**.
3. In Project Settings > Deployment Protection, make sure production is not behind Vercel Authentication (the Android app cannot log in to Vercel). The API protects itself with Supabase tokens.
4. Deploy, then open `/api/health`.

### 3. Android APK (GitHub Actions)
1. Repo **Settings > Secrets and variables > Actions**, add:
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `BACKEND_URL` (your Vercel production URL)
2. Push to `main` or run **Android Debug APK** from the Actions tab.
3. Download `jarvis-debug-apk` from the run's Artifacts (kept 14 days) and install it.

Local build: install Android Studio, open `android/`, and set `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `BACKEND_URL` in `~/.gradle/gradle.properties`. A Gradle wrapper is not committed; Android Studio or `gradle wrapper` generates it.

## Security rules

- No secrets in the app or repo. Provider keys (Gemini, Groq, GitHub, Vercel) live only in backend environment variables.
- Third-party tokens are stored encrypted server-side in `connected_accounts`; clients cannot read the token column.
- Every table has RLS scoped to `auth.uid()`, plus explicit grants.
- Free-tier only. Nothing in this project buys or upgrades a plan. Free provider keys have rate limits and daily quotas.
