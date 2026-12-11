# JARVIS

Personal AI coding and development agent for Android.

> **Status: Stage 1 of 9 (foundation).** Only what is listed as "Working" below exists today. Nothing else is claimed to work.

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
| 1 | App shell, 8-screen navigation, theme, Supabase email auth, DB schema + RLS, backend skeleton, APK workflow | **Written, not yet built or tested** |
| 2 | Chat, Gemini + Groq router, streaming, history | Not started |
| 3 | Compact memory engine | Not started |
| 4 | GitHub integration | Not started |
| 5 | Agent mode + Actions engine | Not started |
| 6 | Vercel + Supabase integrations | Not started |
| 7 | Usage monitoring, caching, hardening | Not started |
| 8-9 | Full test pass, release build | Not started |

### Working in Stage 1 (pending first CI build)

- Dark JARVIS theme, drawer navigation with all 8 screens
- Email/password sign in and sign up against Supabase Auth, session stored with `EncryptedSharedPreferences`
- Chat screen UI (local only: replies are a "not connected" notice until Stage 2)
- Settings screen with account info and sign out
- Backend `GET /api/health` and `GET /api/me` (verifies the Supabase JWT, rate limited)
- Database migration for all 11 tables, with RLS

Other screens are labelled placeholders for their stage.

## Setup

### 1. Supabase
1. Create a free project at supabase.com.
2. Run `supabase/migrations/20261211000000_init.sql` in the SQL editor (or `supabase db push`).
3. Auth settings: enable Email provider. Disable "Confirm email" if you want instant sign-in while testing.
4. Copy the project URL and the **anon** key. The anon key is safe in the app; the **service role** key is not, and never goes in the app.

### 2. Backend (Vercel)
1. Import this repo into Vercel and set **Root Directory** to `backend`.
2. Add the variables from `backend/.env.example` in the Vercel dashboard.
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
- Free-tier only. Nothing in this project buys or upgrades a plan.
