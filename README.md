# JARVIS

Personal AI coding and development agent for Android.

> **Status: Stage 5 of 9.** Only what is listed under "Verified" or "Written, untested" exists. Nothing else is claimed to work.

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
| 2 | Chat, Gemini + Groq router, streaming, history | **Verified** |
| 3 | Compact memory engine, Memory and Projects screens | **Verified** (extraction, storage, project memory shown in the app) |
| 4 | GitHub: device-flow connect, repos, files, branches, PRs, issues, Actions viewer | **Verified** (connect and browse work) |
| 5 | Agent Mode and GitHub Actions execution engine | Backend deployed and compiled. Screens and APK install **written, untested** |
| 6 | Vercel + Supabase integrations | Not started |
| 7 | Usage monitoring, caching, hardening | Not started |
| 8-9 | Full test pass, release build | Not started |

### Stage 5: how Agent Mode works

Toggle the robot icon in Chat to switch between conversation and Agent Mode.

1. **Plan.** Your request plus project memory and your repo list become a plan: project kind (Android app, web app, other), repository (new or existing), branch, file list.
2. **Approval gate 1.** Nothing happens until you approve the plan.
3. **Write files** in batches of about 5, kept consistent with each other. Output is validated: truncated files are rejected, and so are `.github/` files, `.env` files and anything that looks like a secret.
4. **Approval gate 2.** You read every file before anything is committed. Existing files that would be overwritten are flagged.
5. **Commit** everything as one commit. The generated code is then dropped from the database, since GitHub holds it.
6. **Build** with a fixed GitHub Actions template (Android debug APK or Node build). Status is polled every 15 seconds.
7. **Fix.** If the build fails, the log's error lines and the relevant files go to the model, corrected files are committed, and the build reruns, up to the retry limit (`max_task_retries`, default 3).
8. **Verify.** Success is reported only when GitHub shows a successful run and, for Android, a live APK artifact. Existing repos also get a pull request.
9. **Install.** The finished APK downloads straight from GitHub and is handed to Android's installer.

Safety: the agent never deletes files, never writes workflows, and never creates a repo or commits without approval. At most 3 unfinished tasks at once. One step runs at a time per task.

Limits: the app drives the steps, so tasks progress while the task screen is open (builds keep running on GitHub if you leave). Generated code may not build, and the automatic fixes may not be enough; the task then fails with the reason. Web builds and Android APKs are supported. Dedicated test-only and validate-only templates are not built yet. Debug APKs from different builds use different signing keys, so uninstall the old build before installing a newer one of the same app.

### Not yet built from the Chat spec

File and image attachments, voice input, and the model selector (AI Models screen). Token counts are stored per message; daily totals need the service-role key (Stage 7).

## Setup

### 1. Supabase
1. Create or choose a Supabase project.
2. Run the files in `supabase/migrations/` in order (SQL editor or `supabase db push`). This project does not auto-grant table access, so the grants migrations are required.
3. Auth: enable the Email provider. Disable "Confirm email" for instant sign-in while testing.
4. Copy the project URL and the **anon** key. The anon key is safe in the app; the **service role** key is not.

> JARVIS shares the project's auth users with any other app in the same Supabase project.

### 2. GitHub OAuth app
1. GitHub > Settings > Developer settings > OAuth Apps > New OAuth App. Homepage and callback URL can be your backend URL (the callback is unused).
2. On the app page tick **Enable Device Flow** and save. Copy the **Client ID**. No client secret is needed.

### 3. Backend (Vercel)
1. Import this repo into Vercel and set **Root Directory** to `backend`.
2. Add the variables from `backend/.env.example` in the dashboard (`GITHUB_CLIENT_ID` is the Client ID from step 2). Mark keys as **Sensitive**.
3. In Project Settings > Deployment Protection, make sure production is not behind Vercel Authentication (the Android app cannot log in to Vercel). The API protects itself with Supabase tokens.
4. Deploy, then open `/api/health`.

### 4. Android APK (GitHub Actions)
1. Repo **Settings > Secrets and variables > Actions**, add `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `BACKEND_URL` (your Vercel production URL).
2. Push to `main` or run **Android Debug APK** from the Actions tab.
3. Download `jarvis-debug-apk` from the run's Artifacts (kept 14 days) and install it.

Local build: install Android Studio, open `android/`, and set the same three values in `~/.gradle/gradle.properties`. A Gradle wrapper is not committed; Android Studio or `gradle wrapper` generates it.

## Security rules

- No secrets in the app or repo. Provider keys (Gemini, Groq) live only in backend environment variables.
- GitHub tokens are stored AES-256-GCM encrypted in `connected_accounts`, with a key that exists only in the backend. The phone never sees the token.
- Every table has RLS scoped to `auth.uid()`, plus explicit grants. The backend acts with each user's own session, not a service-role key.
- Free-tier only. Nothing in this project buys or upgrades a plan. Free provider keys have rate limits and daily quotas.
