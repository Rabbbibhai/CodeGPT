package com.jarvis.app.data

import com.jarvis.app.BuildConfig
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

data class Project(val id: String, val name: String, val repo: String?)

/**
 * Projects live directly in Supabase and are accessed as the signed-in user, so Row Level Security
 * applies. user_id is filled in by the database default, never sent by the app.
 */
class ProjectRepository(private val http: AuthedHttp) {
    private val jsonType = "application/json".toMediaType()
    private val repoPattern = Regex("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")

    private fun rest(table: String): HttpUrl.Builder =
        (BuildConfig.SUPABASE_URL.trimEnd('/') + "/rest/v1/" + table).toHttpUrl().newBuilder()

    private fun request(url: HttpUrl, token: String): Request.Builder =
        Request.Builder()
            .url(url)
            .header("apikey", BuildConfig.SUPABASE_ANON_KEY)
            .header("Authorization", "Bearer $token")

    suspend fun list(): List<Project> {
        val url = rest("projects")
            .addQueryParameter("select", "id,name,repo_full_name")
            .addQueryParameter("status", "eq.active")
            .addQueryParameter("order", "name.asc")
            .addQueryParameter("limit", "50")
            .build()
        val body = http.exec { token -> request(url, token).get().build() }
        val array = JSONArray(body.ifBlank { "[]" })
        return List(array.length()) { i ->
            val o = array.getJSONObject(i)
            Project(
                id = o.getString("id"),
                name = o.optString("name"),
                repo = if (o.isNull("repo_full_name")) null else o.optString("repo_full_name").ifBlank { null },
            )
        }
    }

    suspend fun create(name: String, repo: String?) {
        val cleanName = validName(name)
        val cleanRepo = validRepo(repo)
        val payload = JSONObject().put("name", cleanName)
        if (cleanRepo != null) payload.put("repo_full_name", cleanRepo)
        val url = rest("projects").build()
        try {
            http.exec { token ->
                request(url, token)
                    .header("Prefer", "return=minimal")
                    .post(payload.toString().toRequestBody(jsonType))
                    .build()
            }
        } catch (e: IllegalStateException) {
            if (e.message.orEmpty().contains("duplicate key")) {
                throw IllegalStateException("A project with that name already exists.")
            }
            throw e
        }
    }

    suspend fun rename(id: String, name: String) {
        val cleanName = validName(name)
        val url = rest("projects").addQueryParameter("id", "eq.$id").build()
        val payload = JSONObject().put("name", cleanName).toString().toRequestBody(jsonType)
        try {
            http.exec { token -> request(url, token).header("Prefer", "return=minimal").patch(payload).build() }
        } catch (e: IllegalStateException) {
            if (e.message.orEmpty().contains("duplicate key")) {
                throw IllegalStateException("A project with that name already exists.")
            }
            throw e
        }
    }

    /** Deletes the project and, by cascade, its memory. Conversations are kept and just unlinked. */
    suspend fun delete(id: String) {
        val url = rest("projects").addQueryParameter("id", "eq.$id").build()
        http.exec { token -> request(url, token).delete().build() }
    }

    suspend fun clearMemory(projectId: String) {
        val url = rest("project_memories").addQueryParameter("project_id", "eq.$projectId").build()
        http.exec { token -> request(url, token).delete().build() }
    }

    private fun validName(name: String): String {
        val clean = name.trim().replace(Regex("\\s+"), " ")
        require(clean.length in 3..80) { "Use 3 to 80 characters so JARVIS can recognize the project in chat." }
        return clean
    }

    private fun validRepo(repo: String?): String? {
        val clean = repo?.trim().orEmpty()
        if (clean.isEmpty()) return null
        require(repoPattern.matches(clean)) { "Repository must look like owner/name." }
        return clean
    }
}
