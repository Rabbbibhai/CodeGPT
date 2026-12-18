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
import java.io.File
import java.io.IOException
import java.util.zip.ZipInputStream

data class AgentRepo(val fullName: String?, val name: String, val create: Boolean, val isPrivate: Boolean)
data class AgentStep(val title: String, val detail: String, val state: String)
data class AgentFile(val path: String, val purpose: String, val done: Boolean)
data class AgentPendingFile(val path: String, val chars: Int)
data class AgentEvent(val kind: String, val summary: String, val at: String)
data class AgentListItem(val id: String, val goal: String, val status: String, val phase: String?, val updatedAt: String)

data class AgentTask(
    val id: String,
    val goal: String,
    val status: String,
    val phase: String?,
    val kind: String?,
    val summary: String?,
    val repo: AgentRepo?,
    val branch: String?,
    val steps: List<AgentStep>,
    val files: List<AgentFile>,
    val pendingFiles: List<AgentPendingFile>,
    val overwrites: List<String>,
    val attempt: Int,
    val retryCount: Int,
    val maxRetries: Int,
    val resultSummary: String?,
    val errorSummary: String?,
    val events: List<AgentEvent>,
    val next: String?,
    val retryAfterSec: Int?,
    val runId: Long?,
    val artifactId: Long?,
    val createdAt: String,
)

/** Talks to the JARVIS agent endpoints. The app only drives the loop; all decisions are made server-side. */
class AgentApi(private val http: AuthedHttp, private val downloader: OkHttpClient) {
    private val jsonType = "application/json".toMediaType()

    private fun url(path: String, vararg query: Pair<String, String>): HttpUrl {
        check(!BuildConfig.BACKEND_URL.contains("YOUR_BACKEND")) { "The backend URL is not configured in this build." }
        val builder = (BuildConfig.BACKEND_URL.trimEnd('/') + path).toHttpUrl().newBuilder()
        for ((k, v) in query) builder.addQueryParameter(k, v)
        return builder.build()
    }

    private suspend fun get(url: HttpUrl): String =
        http.exec { token -> Request.Builder().url(url).header("Authorization", "Bearer $token").get().build() }

    private suspend fun post(url: HttpUrl, json: JSONObject = JSONObject()): String =
        http.exec { token ->
            Request.Builder().url(url).header("Authorization", "Bearer $token")
                .post(json.toString().toRequestBody(jsonType)).build()
        }

    suspend fun list(): List<AgentListItem> {
        val array = JSONArray(get(url("/api/agent/tasks")))
        return List(array.length()) { i ->
            val o = array.getJSONObject(i)
            AgentListItem(
                id = o.getString("id"),
                goal = o.optString("goal"),
                status = o.optString("status"),
                phase = o.text("phase"),
                updatedAt = o.optString("updatedAt"),
            )
        }
    }

    suspend fun create(goal: String): AgentTask =
        parse(JSONObject(post(url("/api/agent/tasks"), JSONObject().put("goal", goal))))

    suspend fun get(id: String): AgentTask = parse(JSONObject(get(url("/api/agent/tasks/$id"))))

    suspend fun approve(id: String, gate: String): AgentTask =
        parse(JSONObject(post(url("/api/agent/tasks/$id/approve"), JSONObject().put("gate", gate))))

    suspend fun step(id: String): AgentTask = parse(JSONObject(post(url("/api/agent/tasks/$id/step"))))

    suspend fun cancel(id: String): AgentTask = parse(JSONObject(post(url("/api/agent/tasks/$id/cancel"))))

    suspend fun delete(id: String) {
        val u = url("/api/agent/tasks/$id")
        http.exec { token -> Request.Builder().url(u).header("Authorization", "Bearer $token").delete().build() }
    }

    suspend fun preview(id: String, path: String): String {
        val o = JSONObject(get(url("/api/agent/tasks/$id/preview", "path" to path)))
        val suffix = if (o.optBoolean("truncated")) "\n\n\u2026 (preview truncated)" else ""
        return o.optString("content") + suffix
    }

    /**
     * Downloads the build artifact (a zip) straight from GitHub's short-lived signed link, so the file
     * never passes through the backend, and extracts the APK into the app cache.
     */
    suspend fun downloadApk(cacheDir: File, repoFullName: String, artifactId: Long): File {
        val linkJson = JSONObject(get(url("/api/github/repos/$repoFullName/artifacts/$artifactId/download-url")))
        val link = linkJson.optString("url")
        check(link.startsWith("https://")) { "GitHub did not return a download link." }

        return withContext(Dispatchers.IO) {
            val dir = File(cacheDir, "apk").apply { mkdirs() }
            dir.listFiles()?.forEach { it.delete() }
            val zip = File(dir, "artifact.zip")
            val apk = File(dir, "app.apk")
            try {
                downloader.newCall(Request.Builder().url(link).build()).execute().use { response ->
                    if (!response.isSuccessful) throw IllegalStateException("The download failed (${response.code}). Try again.")
                    val body = response.body ?: throw IllegalStateException("The download was empty.")
                    if (body.contentLength() > MAX_DOWNLOAD_BYTES) throw IllegalStateException("The artifact is too large.")
                    body.byteStream().use { input -> zip.outputStream().use { out -> input.copyTo(out) } }
                }
                var found = false
                ZipInputStream(zip.inputStream().buffered()).use { zis ->
                    var entry = zis.nextEntry
                    while (entry != null) {
                        if (!entry.isDirectory && entry.name.endsWith(".apk")) {
                            apk.outputStream().use { out -> zis.copyTo(out) }
                            found = true
                            break
                        }
                        entry = zis.nextEntry
                    }
                }
                if (!found) throw IllegalStateException("No APK was found inside the build artifact.")
                apk
            } catch (e: IOException) {
                throw IllegalStateException("Network error while downloading. Check your connection and try again.")
            } finally {
                zip.delete()
            }
        }
    }

    // ---------- parsing ----------

    private fun JSONObject.text(name: String): String? = if (isNull(name)) null else optString(name).ifBlank { null }

    private fun JSONObject.longOrNull(name: String): Long? = if (isNull(name) || !has(name)) null else optLong(name)

    private fun strings(array: JSONArray?): List<String> =
        if (array == null) emptyList() else List(array.length()) { array.optString(it) }

    private fun parse(o: JSONObject): AgentTask {
        val repo = o.optJSONObject("repo")
        val build = o.optJSONObject("build")
        val steps = o.optJSONArray("steps") ?: JSONArray()
        val files = o.optJSONArray("files") ?: JSONArray()
        val pending = o.optJSONArray("pendingFiles") ?: JSONArray()
        val events = o.optJSONArray("events") ?: JSONArray()
        return AgentTask(
            id = o.getString("id"),
            goal = o.optString("goal"),
            status = o.optString("status"),
            phase = o.text("phase"),
            kind = o.text("kind"),
            summary = o.text("summary"),
            repo = repo?.let { AgentRepo(it.text("fullName"), it.optString("name"), it.optBoolean("create"), it.optBoolean("private")) },
            branch = o.text("branch"),
            steps = List(steps.length()) { i ->
                val s = steps.getJSONObject(i)
                AgentStep(s.optString("title"), s.optString("detail"), s.optString("state"))
            },
            files = List(files.length()) { i ->
                val f = files.getJSONObject(i)
                AgentFile(f.optString("path"), f.optString("purpose"), f.optBoolean("done"))
            },
            pendingFiles = List(pending.length()) { i ->
                val f = pending.getJSONObject(i)
                AgentPendingFile(f.optString("path"), f.optInt("chars"))
            },
            overwrites = strings(o.optJSONArray("overwrites")),
            attempt = o.optInt("attempt", 1),
            retryCount = o.optInt("retryCount"),
            maxRetries = o.optInt("maxRetries", 3),
            resultSummary = o.text("resultSummary"),
            errorSummary = o.text("errorSummary"),
            events = List(events.length()) { i ->
                val e = events.getJSONObject(i)
                AgentEvent(e.optString("kind"), e.optString("summary"), e.optString("at"))
            },
            next = o.text("next"),
            retryAfterSec = if (o.isNull("retryAfterSec")) null else o.optInt("retryAfterSec"),
            runId = build?.longOrNull("runId"),
            artifactId = build?.longOrNull("artifactId"),
            createdAt = o.optString("createdAt"),
        )
    }

    private companion object {
        const val MAX_DOWNLOAD_BYTES = 250L * 1024 * 1024
    }
}
