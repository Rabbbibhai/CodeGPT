package com.jarvis.app.data

import com.jarvis.app.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException

data class ConversationSummary(val id: String, val title: String, val updatedAt: String)

data class StoredMessage(val role: String, val content: String)

/**
 * Reads and edits conversations directly through Supabase's REST API as the signed-in user.
 * Row Level Security guarantees each user only ever sees their own rows.
 */
class ConversationRepository(private val auth: AuthRepository, private val client: OkHttpClient) {
    private val jsonType = "application/json".toMediaType()

    private fun restUrl(table: String): HttpUrl.Builder =
        (BuildConfig.SUPABASE_URL.trimEnd('/') + "/rest/v1/" + table).toHttpUrl().newBuilder()

    private fun request(url: HttpUrl, token: String): Request.Builder =
        Request.Builder()
            .url(url)
            .header("apikey", BuildConfig.SUPABASE_ANON_KEY)
            .header("Authorization", "Bearer $token")

    suspend fun list(query: String): List<ConversationSummary> {
        val url = restUrl("conversations")
            .addQueryParameter("select", "id,title,updated_at")
            .addQueryParameter("order", "updated_at.desc")
            .addQueryParameter("limit", "50")
        val q = query.replace(Regex("[*,()%]"), " ").trim()
        if (q.isNotEmpty()) url.addQueryParameter("title", "ilike.*$q*")
        val built = url.build()

        val body = exec { token -> request(built, token).get().build() }
        val array = JSONArray(body)
        return List(array.length()) { i ->
            val o = array.getJSONObject(i)
            ConversationSummary(o.getString("id"), o.optString("title", "Untitled"), o.optString("updated_at"))
        }
    }

    suspend fun messages(conversationId: String): List<StoredMessage> {
        val url = restUrl("messages")
            .addQueryParameter("select", "role,content")
            .addQueryParameter("conversation_id", "eq.$conversationId")
            .addQueryParameter("order", "created_at.asc")
            .addQueryParameter("limit", "300")
            .build()
        val body = exec { token -> request(url, token).get().build() }
        val array = JSONArray(body)
        return List(array.length()) { i ->
            val o = array.getJSONObject(i)
            StoredMessage(o.getString("role"), o.getString("content"))
        }.filter { it.role == "user" || it.role == "assistant" }
    }

    suspend fun rename(conversationId: String, title: String) {
        val clean = title.trim().take(120)
        require(clean.isNotEmpty()) { "Title can't be empty." }
        val url = restUrl("conversations").addQueryParameter("id", "eq.$conversationId").build()
        val payload = JSONObject().put("title", clean).toString().toRequestBody(jsonType)
        exec { token -> request(url, token).header("Prefer", "return=minimal").patch(payload).build() }
    }

    suspend fun delete(conversationId: String) {
        val url = restUrl("conversations").addQueryParameter("id", "eq.$conversationId").build()
        exec { token -> request(url, token).delete().build() }
    }

    /** Runs a request with a fresh token, retrying once after a forced refresh on 401. */
    private suspend fun exec(build: (token: String) -> Request): String = withContext(Dispatchers.IO) {
        for (attempt in 0..1) {
            val token = auth.accessToken(forceRefresh = attempt > 0) ?: throw SessionExpiredException()
            val result = try {
                client.newCall(build(token)).execute().use { it.code to it.body?.string().orEmpty() }
            } catch (e: IOException) {
                throw IllegalStateException("Network error. Check your connection and try again.")
            }
            val (code, body) = result
            if (code == 401 && attempt == 0) continue
            if (code !in 200..299) {
                val message = runCatching { JSONObject(body).optString("message") }.getOrNull().orEmpty()
                throw IllegalStateException(message.ifBlank { "Request failed ($code)." })
            }
            return@withContext body.ifBlank { "[]" }
        }
        throw SessionExpiredException()
    }
}
