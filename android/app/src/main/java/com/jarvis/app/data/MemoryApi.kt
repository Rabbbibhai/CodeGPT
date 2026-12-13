package com.jarvis.app.data

import com.jarvis.app.BuildConfig
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

data class MemoryItem(
    val id: String,
    val layer: String,
    val kind: String,
    val text: String,
    val subject: String?,
    val importance: Int,
)

data class ProjectMemory(
    val stack: String?,
    val arch: String?,
    val status: String?,
    val deploy: String?,
    val repo: String?,
    val decisions: List<String>,
    val done: List<String>,
    val todo: List<String>,
    val errors: List<String>,
    val files: List<String>,
) {
    val isEmpty: Boolean
        get() = listOf(stack, arch, status, deploy, repo).all { it == null } &&
            listOf(decisions, done, todo, errors, files).all { it.isEmpty() }
}

data class ProjectWithMemory(val id: String, val name: String, val memory: ProjectMemory?)

data class MemorySnapshot(
    val core: List<MemoryItem>,
    val archive: List<MemoryItem>,
    val projects: List<ProjectWithMemory>,
)

/** Reads, edits and deletes memories through the backend, which decodes the compact binary format. */
class MemoryApi(private val http: AuthedHttp) {
    private val jsonType = "application/json".toMediaType()

    private fun base(): String {
        check(!BuildConfig.BACKEND_URL.contains("YOUR_BACKEND")) { "The backend URL is not configured in this build." }
        return BuildConfig.BACKEND_URL.trimEnd('/') + "/api/memory"
    }

    suspend fun load(): MemorySnapshot {
        val url = base()
        val body = http.exec { token -> Request.Builder().url(url).header("Authorization", "Bearer $token").get().build() }
        val json = JSONObject(body)
        return MemorySnapshot(
            core = items(json.optJSONArray("core")),
            archive = items(json.optJSONArray("archive")),
            projects = projects(json.optJSONArray("projects")),
        )
    }

    suspend fun edit(id: String, text: String) {
        val url = "${base()}/$id"
        val payload = JSONObject().put("text", text).toString().toRequestBody(jsonType)
        http.exec { token -> Request.Builder().url(url).header("Authorization", "Bearer $token").patch(payload).build() }
    }

    suspend fun delete(id: String) {
        val url = "${base()}/$id"
        http.exec { token -> Request.Builder().url(url).header("Authorization", "Bearer $token").delete().build() }
    }

    // org.json turns a JSON null into the string "null", so nullable fields are checked explicitly.
    private fun JSONObject.optText(name: String): String? =
        if (isNull(name)) null else optString(name).ifBlank { null }

    private fun items(array: JSONArray?): List<MemoryItem> {
        if (array == null) return emptyList()
        return List(array.length()) { i ->
            val o = array.getJSONObject(i)
            MemoryItem(
                id = o.getString("id"),
                layer = o.optString("layer"),
                kind = o.optString("kind", "note"),
                text = o.optString("text"),
                subject = o.optText("subject"),
                importance = o.optInt("importance", 3),
            )
        }
    }

    private fun projects(array: JSONArray?): List<ProjectWithMemory> {
        if (array == null) return emptyList()
        return List(array.length()) { i ->
            val o = array.getJSONObject(i)
            val mem = o.optJSONObject("memory")
            ProjectWithMemory(
                id = o.getString("id"),
                name = o.optString("name"),
                memory = mem?.let {
                    ProjectMemory(
                        stack = it.optText("stack"),
                        arch = it.optText("arch"),
                        status = it.optText("status"),
                        deploy = it.optText("deploy"),
                        repo = it.optText("repo"),
                        decisions = strings(it.optJSONArray("decisions")),
                        done = strings(it.optJSONArray("done")),
                        todo = strings(it.optJSONArray("todo")),
                        errors = strings(it.optJSONArray("errors")),
                        files = strings(it.optJSONArray("files")),
                    )
                },
            )
        }
    }

    private fun strings(array: JSONArray?): List<String> =
        if (array == null) emptyList() else List(array.length()) { array.optString(it) }.filter { it.isNotBlank() }
}
