package com.jarvis.app.data

import com.jarvis.app.BuildConfig
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.FlowCollector
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.isActive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

sealed interface ChatEvent {
    data class Meta(val conversationId: String) : ChatEvent
    data class Start(val provider: String, val model: String) : ChatEvent
    data class Delta(val text: String) : ChatEvent
    data class Fallback(val from: String, val to: String) : ChatEvent
    data object Done : ChatEvent
    data class Error(val message: String) : ChatEvent
}

/** Streams chat replies from the JARVIS backend (/api/chat) as server-sent events. */
class ChatApi(private val auth: AuthRepository, baseClient: OkHttpClient) {
    // Streams can run up to ~60s on the server, so no overall call timeout.
    private val client = baseClient.newBuilder()
        .readTimeout(75, TimeUnit.SECONDS)
        .callTimeout(0, TimeUnit.SECONDS)
        .build()
    private val jsonType = "application/json".toMediaType()

    fun stream(message: String, conversationId: String?): Flow<ChatEvent> = flow {
        if (BuildConfig.BACKEND_URL.contains("YOUR_BACKEND")) {
            emit(ChatEvent.Error("The backend URL is not configured in this build."))
            return@flow
        }
        val payload = JSONObject().put("message", message)
        if (conversationId != null) payload.put("conversationId", conversationId)
        val url = BuildConfig.BACKEND_URL.trimEnd('/') + "/api/chat"

        for (attempt in 0..1) {
            val token = auth.accessToken(forceRefresh = attempt > 0) ?: throw SessionExpiredException()
            val request = Request.Builder()
                .url(url)
                .header("Authorization", "Bearer $token")
                .header("Accept", "text/event-stream")
                .post(payload.toString().toRequestBody(jsonType))
                .build()
            val call = client.newCall(request)
            // Stopping generation cancels the collector, which cancels the network call.
            val handle = currentCoroutineContext()[Job]?.invokeOnCompletion { call.cancel() }
            var retry = false
            try {
                val resp = call.execute()
                try {
                    if (resp.code == 401 && attempt == 0) {
                        retry = true
                    } else if (!resp.isSuccessful) {
                        emit(ChatEvent.Error(errorMessage(resp.body?.string().orEmpty(), resp.code)))
                    } else {
                        readEvents(resp)
                    }
                } finally {
                    resp.close()
                }
            } catch (e: IOException) {
                if (!currentCoroutineContext().isActive) throw CancellationException("Cancelled")
                throw IllegalStateException("Network error. Check your connection and try again.")
            } finally {
                handle?.dispose()
            }
            if (retry) continue
            return@flow
        }
    }.flowOn(Dispatchers.IO)

    private suspend fun FlowCollector<ChatEvent>.readEvents(resp: Response) {
        val source = resp.body?.source() ?: return
        while (true) {
            val line = source.readUtf8Line() ?: break
            if (!line.startsWith("data:")) continue
            val data = line.removePrefix("data:").trim()
            if (data.isEmpty()) continue
            parse(data)?.let { emit(it) }
        }
    }

    private fun parse(data: String): ChatEvent? {
        val json = runCatching { JSONObject(data) }.getOrNull() ?: return null
        return when (json.optString("type")) {
            "meta" -> ChatEvent.Meta(json.optString("conversationId"))
            "start" -> ChatEvent.Start(json.optString("provider"), json.optString("model"))
            "delta" -> ChatEvent.Delta(json.optString("text"))
            "fallback" -> ChatEvent.Fallback(json.optString("from"), json.optString("to"))
            "done" -> ChatEvent.Done
            "error" -> ChatEvent.Error(json.optString("message").ifBlank { "Something went wrong." })
            else -> null
        }
    }

    private fun errorMessage(body: String, code: Int): String {
        val fromServer = runCatching { JSONObject(body).optString("error") }.getOrNull().orEmpty()
        return fromServer.ifBlank { "Request failed ($code)." }
    }
}
