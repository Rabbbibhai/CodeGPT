package com.jarvis.app.data

import com.jarvis.app.BuildConfig
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

data class DeviceStart(val deviceCode: String, val userCode: String, val verificationUri: String, val expiresIn: Int, val interval: Int)
data class PollResult(val status: String, val login: String?, val interval: Int?)

data class Repo(
    val name: String,
    val fullName: String,
    val isPrivate: Boolean,
    val description: String?,
    val defaultBranch: String,
    val language: String?,
    val updatedAt: String,
)

data class RepoEntry(val name: String, val path: String, val isDir: Boolean, val size: Long)
data class FileContent(val path: String, val size: Long, val text: String?, val binary: Boolean, val tooLarge: Boolean)
data class Contents(val entries: List<RepoEntry>?, val file: FileContent?)
data class Branch(val name: String, val isProtected: Boolean)
data class PullRequest(val number: Int, val title: String, val state: String, val draft: Boolean, val author: String, val head: String, val base: String)
data class Issue(val number: Int, val title: String, val state: String, val author: String, val labels: List<String>, val comments: Int)
data class Run(val id: Long, val name: String, val runNumber: Int, val status: String, val conclusion: String?, val branch: String, val event: String)
data class Job(val id: Long, val name: String, val status: String, val conclusion: String?, val failedSteps: List<String>)
data class RunDetail(val id: Long, val name: String, val status: String, val conclusion: String?, val jobs: List<Job>)
data class JobLog(val errorLines: List<String>, val tail: String, val truncated: Boolean)

/**
 * GitHub access through the JARVIS backend. The GitHub token never reaches the phone: the backend
 * decrypts it per request. Connection status is read straight from Supabase (RLS: own row only).
 */
class GithubApi(private val http: AuthedHttp) {
    private val jsonType = "application/json".toMediaType()

    private fun apiUrl(path: String, vararg query: Pair<String, String?>): HttpUrl {
        check(!BuildConfig.BACKEND_URL.contains("YOUR_BACKEND")) { "The backend URL is not configured in this build." }
        val builder = (BuildConfig.BACKEND_URL.trimEnd('/') + "/api/github" + path).toHttpUrl().newBuilder()
        for ((k, v) in query) if (!v.isNullOrEmpty()) builder.addQueryParameter(k, v)
        return builder.build()
    }

    private suspend fun get(url: HttpUrl): String =
        http.exec { token -> Request.Builder().url(url).header("Authorization", "Bearer $token").get().build() }

    private suspend fun post(url: HttpUrl, json: JSONObject): String =
        http.exec { token ->
            Request.Builder().url(url).header("Authorization", "Bearer $token")
                .post(json.toString().toRequestBody(jsonType)).build()
        }

    private fun JSONObject.text(name: String): String? = if (isNull(name)) null else optString(name).ifBlank { null }

    // ---------- connection ----------

    private fun accountsUrl(): HttpUrl =
        (BuildConfig.SUPABASE_URL.trimEnd('/') + "/rest/v1/connected_accounts").toHttpUrl().newBuilder()
            .addQueryParameter("provider", "eq.github")
            .build()

    /** The connected GitHub login, or null if GitHub is not connected. */
    suspend fun connectedLogin(): String? {
        val url = accountsUrl().newBuilder().addQueryParameter("select", "external_id").build()
        val body = http.exec { token ->
            Request.Builder().url(url).header("apikey", BuildConfig.SUPABASE_ANON_KEY)
                .header("Authorization", "Bearer $token").get().build()
        }
        val array = JSONArray(body.ifBlank { "[]" })
        return if (array.length() == 0) null else array.getJSONObject(0).text("external_id") ?: "GitHub"
    }

    suspend fun disconnect() {
        val url = accountsUrl()
        http.exec { token ->
            Request.Builder().url(url).header("apikey", BuildConfig.SUPABASE_ANON_KEY)
                .header("Authorization", "Bearer $token").delete().build()
        }
    }

    suspend fun startConnect(): DeviceStart {
        val o = JSONObject(post(apiUrl("/connect/start"), JSONObject()))
        return DeviceStart(
            deviceCode = o.getString("deviceCode"),
            userCode = o.getString("userCode"),
            verificationUri = o.optString("verificationUri", "https://github.com/login/device"),
            expiresIn = o.optInt("expiresIn", 900),
            interval = o.optInt("interval", 5),
        )
    }

    suspend fun poll(deviceCode: String): PollResult {
        val o = JSONObject(post(apiUrl("/connect/poll"), JSONObject().put("deviceCode", deviceCode)))
        return PollResult(
            status = o.optString("status"),
            login = o.text("login"),
            interval = if (o.has("interval")) o.optInt("interval") else null,
        )
    }

    // ---------- repositories ----------

    suspend fun repos(): List<Repo> {
        val array = JSONArray(get(apiUrl("/repos")))
        return List(array.length()) { i -> parseRepo(array.getJSONObject(i)) }
    }

    suspend fun createRepo(name: String, isPrivate: Boolean, description: String) {
        val json = JSONObject().put("name", name.trim()).put("private", isPrivate)
        if (description.isNotBlank()) json.put("description", description.trim())
        post(apiUrl("/repos"), json)
    }

    private fun parseRepo(o: JSONObject) = Repo(
        name = o.optString("name"),
        fullName = o.optString("fullName"),
        isPrivate = o.optBoolean("private"),
        description = o.text("description"),
        defaultBranch = o.optString("defaultBranch", "main"),
        language = o.text("language"),
        updatedAt = o.optString("updatedAt"),
    )

    suspend fun contents(fullName: String, path: String): Contents {
        val o = JSONObject(get(apiUrl("/repos/$fullName/contents", "path" to path)))
        if (o.optString("type") == "dir") {
            val array = o.optJSONArray("entries") ?: JSONArray()
            return Contents(
                entries = List(array.length()) { i ->
                    val e = array.getJSONObject(i)
                    RepoEntry(e.optString("name"), e.optString("path"), e.optString("type") == "dir", e.optLong("size"))
                },
                file = null,
            )
        }
        return Contents(
            entries = null,
            file = FileContent(
                path = o.optString("path"),
                size = o.optLong("size"),
                text = o.text("text"),
                binary = o.optBoolean("binary"),
                tooLarge = o.optBoolean("tooLarge"),
            ),
        )
    }

    suspend fun branches(fullName: String): List<Branch> {
        val array = JSONArray(get(apiUrl("/repos/$fullName/branches")))
        return List(array.length()) { i ->
            val o = array.getJSONObject(i)
            Branch(o.optString("name"), o.optBoolean("protected"))
        }
    }

    suspend fun pullRequests(fullName: String): List<PullRequest> {
        val array = JSONArray(get(apiUrl("/repos/$fullName/pulls", "state" to "all")))
        return List(array.length()) { i ->
            val o = array.getJSONObject(i)
            PullRequest(
                number = o.optInt("number"),
                title = o.optString("title"),
                state = o.optString("state"),
                draft = o.optBoolean("draft"),
                author = o.optString("author"),
                head = o.optString("head"),
                base = o.optString("base"),
            )
        }
    }

    suspend fun issues(fullName: String): List<Issue> {
        val array = JSONArray(get(apiUrl("/repos/$fullName/issues", "state" to "all")))
        return List(array.length()) { i ->
            val o = array.getJSONObject(i)
            val labels = o.optJSONArray("labels")
            Issue(
                number = o.optInt("number"),
                title = o.optString("title"),
                state = o.optString("state"),
                author = o.optString("author"),
                labels = if (labels == null) emptyList() else List(labels.length()) { labels.optString(it) },
                comments = o.optInt("comments"),
            )
        }
    }

    suspend fun runs(fullName: String): List<Run> {
        val array = JSONArray(get(apiUrl("/repos/$fullName/runs")))
        return List(array.length()) { i ->
            val o = array.getJSONObject(i)
            Run(
                id = o.optLong("id"),
                name = o.optString("name"),
                runNumber = o.optInt("runNumber"),
                status = o.optString("status"),
                conclusion = o.text("conclusion"),
                branch = o.optString("branch"),
                event = o.optString("event"),
            )
        }
    }

    suspend fun runDetail(fullName: String, runId: Long): RunDetail {
        val o = JSONObject(get(apiUrl("/repos/$fullName/runs/$runId")))
        val jobs = o.optJSONArray("jobs") ?: JSONArray()
        return RunDetail(
            id = o.optLong("id"),
            name = o.optString("name"),
            status = o.optString("status"),
            conclusion = o.text("conclusion"),
            jobs = List(jobs.length()) { i ->
                val j = jobs.getJSONObject(i)
                val steps = j.optJSONArray("failedSteps")
                Job(
                    id = j.optLong("id"),
                    name = j.optString("name"),
                    status = j.optString("status"),
                    conclusion = j.text("conclusion"),
                    failedSteps = if (steps == null) emptyList() else List(steps.length()) { steps.optString(it) },
                )
            },
        )
    }

    suspend fun jobLog(fullName: String, jobId: Long): JobLog {
        val o = JSONObject(get(apiUrl("/repos/$fullName/jobs/$jobId/logs")))
        val lines = o.optJSONArray("errorLines") ?: JSONArray()
        return JobLog(
            errorLines = List(lines.length()) { lines.optString(it) },
            tail = o.optString("tail"),
            truncated = o.optBoolean("truncated"),
        )
    }
}
