# JARVIS

Personal AI coding and development agent for Android.

> **Status: Stage 2 of 9.** Only what is listed under "Verified" or "Written, untested" exists. Nothing else is claimed to work.

## Layout

| Path | Contents |
|---|---|
| `android/` | Kotlin + Jetpack Compose + Material 3 app (MVVM) |
| `backend/` | Next.js (TypeScript) API for Vercel Hobby |
| `supabase/migrations/` | Postgres schema with Row Level Security |
| `.github/workflows/` | CI that builds the debug APK |

## Stage status

| Stage | Scope | State |
|---|---|---|
| 1 | App shell, navigation, theme, Supabase auth, DB schema + RLS, backend skeleton, APK workflow | **Verified** (APK built, sign-in works, DB rows created) |
| 2 | Chat, Gemini + Groq router, streaming, history | **Written, untested** (backend deployed and compiled; first real chat not yet run) |
| 3 | Compact memory engine | Not started |
| 4 | GitHub integration | Not started |
| 5 | Agent mode + Actions engine | Not started |
| 6 | Vercel + Supabase integrations | Not started |
| 7 | Usage monitoring, caching, hardening | Not started |
| 8-9 | Full test pass, release build | Not started |

### Stage 2 contents

- `POST /api/chat`: verifies the Supabase JWT, saves messages under the user's own Row Level Security, streams the reply as server-sent events.
- AI router: Gemini (`gemini-2.5-flash`) first, Groq (`openai/gpt-oss-120b`) as fallback. Falls back only if the primary fails before producing text. Rate-limited providers are skipped for their retry-after window.
- Context: only the last 30 messages (about 24k characters) are sent, never the whole history.
- App: streaming replies, stop button, Markdown with highlighted and copyable code blocks, copy response, conversation history with search, rename and delete, automatic session refresh.
- Conversation list, rename and delete go straight from the app to Supabase (no Vercel invocations).

### Not yet built from the Chat spec

File and image attachments, voice input, the model selector UI (AI Models screen), the Agent Mode toggle, and token usage totals. Token counts are stored per message; daily totals need the service-role key (Stage 7).

## Setup

### 1. Supabase
1. Create or choose a Supabase project.
2. Run the files in `supabase/migrations/` in order (SQL editor or `supabase db push`).
3. Auth: enable the Email provider. Disable "Confirm email" for instant sign-in while testing.
4. Copy the project URL and the **anon** key. The anon key is safe in the app; the **service role** key is not.

> JARVIS shares the project's auth users with any other app in the same Supabase project.

### 2. Backend (Vercel)
1. Import this repo into Vercel and set **Root Directory** to `backend`.
2. Add the variables from `backend/.env.example` in the dashboard. Mark keys as **Sensitive**.
3. Deploy, then open `/api/health`.

### 3. Android APK (GitHub Actions)
1. Repo **Settings > Secrets and variables > Actions**, add:
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `BACKEND_URL` (your Vercel URL)
2. Push to `main` or run **Android Debug APK** from the Actions tab.
3. Download `jarvis-debug-apk` from the run's Artifacts (kept 14 days) and install it.

Local build: install Android Studio, open `android/`, and set `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `BACKEND_URL` in `~/.gradle/gradle.properties`. A Gradle wrapper is not committed; Android Studio or `gradle wrapper` generates it.

## Security rules

- No secrets in the app or repo. Provider keys (Gemini, Groq, GitHub, Vercel) live only in backend environment variables.
- Third-party tokens are stored encrypted server-side in `connected_accounts`; clients cannot read the token column.
- Every table has RLS scoped to `auth.uid()`.
- Free-tier only. Nothing in this project buys or upgrades a plan. Free provider keys have rate limits and daily quotas.
