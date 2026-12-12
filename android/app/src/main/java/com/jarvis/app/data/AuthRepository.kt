package com.jarvis.app.data

import com.jarvis.app.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

class SessionExpiredException : IllegalStateException("Your session expired. Please sign in again.")

class AuthHttpException(val code: Int, message: String) : IllegalStateException(message)

/** Talks to Supabase Auth (GoTrue) over REST. Uses only the public anon key. */
class AuthRepository(private val store: SessionStore) {
    private val client = OkHttpClient.Builder().callTimeout(20, TimeUnit.SECONDS).build()
    private val jsonType = "application/json".toMediaType()
    private val refreshLock = Mutex()

    private val _signedIn = MutableStateFlow(store.accessToken != null)
    val signedIn: StateFlow<Boolean> = _signedIn.asStateFlow()

    val isConfigured: Boolean
        get() = !BuildConfig.SUPABASE_URL.contains("YOUR_PROJECT") &&
            BuildConfig.SUPABASE_ANON_KEY != "YOUR_ANON_KEY"

    fun email(): String? = store.email

    suspend fun signIn(email: String, password: String): Result<Unit> = runCatching {
        requireConfigured()
        val body = JSONObject().put("email", email).put("password", password)
        saveSession(post("/auth/v1/token?grant_type=password", body))
    }

    /** Returns true if signed in immediately, false if email confirmation is required. */
    suspend fun signUp(email: String, password: String): Result<Boolean> = runCatching {
        requireConfigured()
        val body = JSONObject().put("email", email).put("password", password)
        val response = post("/auth/v1/signup", body)
        if (response.has("access_token")) {
            saveSession(response)
            true
        } else {
            false
        }
    }

    fun signOut() {
        store.clear()
        _signedIn.value = false
    }

    /**
     * Returns a valid access token, refreshing it first if it is close to expiry.
     * Returns null if there is no session (or the refresh was rejected, which signs the user out).
     * Throws on network failure so callers can show an error without losing the session.
     */
    suspend fun accessToken(forceRefresh: Boolean = false): String? {
        val current = store.accessToken ?: return null
        val now = System.currentTimeMillis() / 1000
        if (!forceRefresh && store.expiresAt - now > 60) return current

        return refreshLock.withLock {
            val latest = store.accessToken ?: return@withLock null
            // Another caller refreshed while we waited for the lock.
            if (latest != current) return@withLock latest
            refresh()
        }
    }

    private suspend fun refresh(): String? {
        val refreshToken = store.refreshToken
        if (refreshToken == null) {
            signOut()
            return null
        }
        return try {
            saveSession(post("/auth/v1/token?grant_type=refresh_token", JSONObject().put("refresh_token", refreshToken)))
            store.accessToken
        } catch (e: AuthHttpException) {
            if (e.code in 400..499) {
                signOut()
                null
            } else {
                throw e
            }
        }
    }

    private fun requireConfigured() {
        check(isConfigured) { "Supabase is not configured in this build. Set SUPABASE_URL and SUPABASE_ANON_KEY." }
    }

    private fun saveSession(response: JSONObject) {
        val now = System.currentTimeMillis() / 1000
        store.accessToken = response.getString("access_token")
        store.refreshToken = response.optString("refresh_token").ifBlank { null }
        store.expiresAt = response.optLong("expires_at", 0L).takeIf { it > 0 }
            ?: (now + response.optLong("expires_in", 3600L))
        response.optJSONObject("user")?.optString("email")?.ifBlank { null }?.let { store.email = it }
        _signedIn.value = true
    }

    private suspend fun post(path: String, body: JSONObject): JSONObject = withContext(Dispatchers.IO) {
        val request = Request.Builder()
            .url(BuildConfig.SUPABASE_URL.trimEnd('/') + path)
            .addHeader("apikey", BuildConfig.SUPABASE_ANON_KEY)
            .post(body.toString().toRequestBody(jsonType))
            .build()
        try {
            client.newCall(request).execute().use { response ->
                val text = response.body?.string().orEmpty()
                val json = runCatching { JSONObject(text) }.getOrDefault(JSONObject())
                if (!response.isSuccessful) {
                    val message = json.optString("msg")
                        .ifBlank { json.optString("error_description") }
                        .ifBlank { json.optString("message") }
                        .ifBlank { "Request failed (${response.code})" }
                    throw AuthHttpException(response.code, message)
                }
                json
            }
        } catch (e: IOException) {
            throw IllegalStateException("Network error. Check your connection and try again.")
        }
    }
}
