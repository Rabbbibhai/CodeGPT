package com.jarvis.app.data

import com.jarvis.app.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

/** Talks to Supabase Auth (GoTrue) over REST. Uses only the public anon key. */
class AuthRepository(private val store: SessionStore) {
    private val client = OkHttpClient.Builder().callTimeout(20, TimeUnit.SECONDS).build()
    private val jsonType = "application/json".toMediaType()

    val isConfigured: Boolean
        get() = !BuildConfig.SUPABASE_URL.contains("YOUR_PROJECT") &&
            BuildConfig.SUPABASE_ANON_KEY != "YOUR_ANON_KEY"

    fun hasSession(): Boolean = store.accessToken != null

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
    }

    private fun requireConfigured() {
        check(isConfigured) { "Supabase is not configured in this build. Set SUPABASE_URL and SUPABASE_ANON_KEY." }
    }

    private fun saveSession(response: JSONObject) {
        store.accessToken = response.getString("access_token")
        store.refreshToken = response.optString("refresh_token").ifBlank { null }
        store.email = response.optJSONObject("user")?.optString("email")?.ifBlank { null }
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
                    throw IllegalStateException(message)
                }
                json
            }
        } catch (e: IOException) {
            throw IllegalStateException("Network error. Check your connection and try again.")
        }
    }
}
