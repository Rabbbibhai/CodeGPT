package com.jarvis.app.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.IOException

/** Runs requests with a fresh access token, retrying once after a forced refresh on 401. */
class AuthedHttp(private val auth: AuthRepository, private val client: OkHttpClient) {

    /** Returns the response body (possibly empty). Throws IllegalStateException with a readable message on failure. */
    suspend fun exec(build: (token: String) -> Request): String = withContext(Dispatchers.IO) {
        for (attempt in 0..1) {
            val token = auth.accessToken(forceRefresh = attempt > 0) ?: throw SessionExpiredException()
            val result = try {
                client.newCall(build(token)).execute().use { it.code to it.body?.string().orEmpty() }
            } catch (e: IOException) {
                throw IllegalStateException("Network error. Check your connection and try again.")
            }
            val (code, body) = result
            if (code == 401 && attempt == 0) continue
            if (code !in 200..299) throw IllegalStateException(errorText(body, code))
            return@withContext body
        }
        throw SessionExpiredException()
    }

    private fun errorText(body: String, code: Int): String {
        val json = runCatching { JSONObject(body) }.getOrNull()
        val message = json?.optString("error").orEmpty().ifBlank { json?.optString("message").orEmpty() }
        return message.ifBlank { "Request failed ($code)." }
    }
}
