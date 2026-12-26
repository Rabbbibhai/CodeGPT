package com.jarvis.app.data

import com.jarvis.app.BuildConfig
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

data class VcLatest(val id: String, val url: String, val state: String, val createdAt: Long)
data class VcProject(val id: String, val name: String, val framework: String?, val repo: String?, val latest: VcLatest?)
data class VcDeployment(
    val id: String,
    val url: String,
    val state: String,
    val target: String,
    val createdAt: Long,
    val commit: String,
    val ref: String?,
)
data class VcDeploymentDetail(val id: String, val url: String, val state: String, val target: String, val errorCode: String?, val errorMessage: String?)
data class VcEnv(val id: String, val key: String, val type: String, val targets: List<String>)
data class VcLogs(val errorLines: List<String>, val tail: String, val truncated: Boolean)

/**
 * Vercel through the JARVIS backend. The Vercel token is sent once when connecting and then lives only,
 * encrypted, on the server. Every change sends an explicit confirm flag after the user confirmed in the app.
 */
class VercelApi(private val http: AuthedHttp) {
    private val jsonType = "application/json".toMediaType()

    private fun apiUrl(path: String): HttpUrl {
        check(!BuildConfig.BACKEND_URL.contains("YOUR_BACKEND")) { "The backend URL is not configured in this build." }
        return (BuildConfig.BACKEND_URL.trimEnd('/') + "/api/vercel" + path).toHttpUrl()
    }

    private suspend fun get(path: String): String {
        val url = apiUrl(path)
        return http.exec { t -> Request.Builder().url(url).header("Authorization", "Bearer $t").get().build() }
    }

    private suspend fun send(path: String, method: String, json: JSONObject): String {
        val url = apiUrl(path)
        val body = json.toString().toRequestBody(jsonType)
        return http.exec { t ->
            Request.Builder().url(url).header("Authorization", "Bearer $t").method(method, body).build()
        }
    }

    private fun JSONObject.text(name: String): String? = if (isNull(name)) null else optString(name).ifBlank { null }

    // ---------- connection ----------

    private fun accountsUrl(): HttpUrl =
        (BuildConfig.SUPABASE_URL.trimEnd('/') + "/rest/v1/connected_accounts").toHttpUrl().newBuilder()
            .addQueryParameter("provider", "eq.vercel")
            .build()

    suspend fun connectedAs(): String? {
        val url = accountsUrl().newBuilder().addQueryParameter("select", "external_id").build()
        val body = http.exec { t ->
            Request.Builder().url(url).header("apikey", BuildConfig.SUPABASE_ANON_KEY)
                .header("Authorization", "Bearer $t").get().build()
        }
        val array = JSONArray(body.ifBlank { "[]" })
        return if (array.length() == 0) null else array.getJSONObject(0).text("external_id") ?: "Vercel"
    }

    suspend fun disconnect() {
        val url = accountsUrl()
        http.exec { t ->
            Request.Builder().url(url).header("apikey", BuildConfig.SUPABASE_ANON_KEY)
                .header("Authorization", "Bearer $t").delete().build()
        }
    }

    suspend fun connect(token: String): String =
        JSONObject(send("/connect", "POST", JSONObject().put("token", token.trim()))).optString("username", "Vercel")

    // ---------- projects ----------

    suspend fun projects(): List<VcProject> {
        val array = JSONArray(get("/projects"))
        return List(array.length()) { i ->
            val o = array.getJSONObject(i)
            val latest = o.optJSONObject("latest")
            VcProject(
                id = o.getString("id"),
                name = o.optString("name"),
                framework = o.text("framework"),
                repo = o.text("repo"),
                latest = latest?.let { VcLatest(it.optString("id"), it.optString("url"), it.optString("state"), it.optLong("createdAt")) },
            )
        }
    }

    suspend fun createProject(name: String, repo: String) {
        send("/projects", "POST", JSONObject().put("name", name.trim()).put("repo", repo.trim()).put("confirm", true))
    }

    suspend fun deployments(projectId: String): List<VcDeployment> {
        val array = JSONArray(get("/projects/$projectId/deployments"))
        return List(array.length()) { i ->
            val o = array.getJSONObject(i)
            VcDeployment(
                id = o.getString("id"),
                url = o.optString("url"),
                state = o.optString("state"),
                target = o.optString("target", "preview"),
                createdAt = o.optLong("createdAt"),
                commit = o.optString("commit"),
                ref = o.text("ref"),
            )
        }
    }

    suspend fun deployment(id: String): VcDeploymentDetail {
        val o = JSONObject(get("/deployments/$id"))
        return VcDeploymentDetail(
            id = o.optString("id"),
            url = o.optString("url"),
            state = o.optString("state"),
            target = o.optString("target", "preview"),
            errorCode = o.text("errorCode"),
            errorMessage = o.text("errorMessage"),
        )
    }

    /** Returns the new deployment's id. */
    suspend fun deploy(projectId: String, production: Boolean): String {
        val json = JSONObject().put("target", if (production) "production" else "preview").put("confirm", true)
        return JSONObject(send("/projects/$projectId/deploy", "POST", json)).getString("id")
    }

    suspend fun redeploy(deploymentId: String, production: Boolean): String {
        val json = JSONObject().put("target", if (production) "production" else "preview").put("confirm", true)
        return JSONObject(send("/deployments/$deploymentId/redeploy", "POST", json)).getString("id")
    }

    suspend fun logs(deploymentId: String): VcLogs {
        val o = JSONObject(get("/deployments/$deploymentId/logs"))
        val lines = o.optJSONArray("errorLines") ?: JSONArray()
        return VcLogs(List(lines.length()) { lines.optString(it) }, o.optString("tail"), o.optBoolean("truncated"))
    }

    // ---------- environment variables ----------

    suspend fun env(projectId: String): List<VcEnv> {
        val array = JSONArray(get("/projects/$projectId/env"))
        return List(array.length()) { i ->
            val o = array.getJSONObject(i)
            val targets = o.optJSONArray("targets") ?: JSONArray()
            VcEnv(o.getString("id"), o.optString("key"), o.optString("type"), List(targets.length()) { targets.optString(it) })
        }
    }

    suspend fun setEnv(projectId: String, key: String, value: String, targets: List<String>, sensitive: Boolean) {
        val json = JSONObject()
            .put("key", key.trim())
            .put("value", value)
            .put("targets", JSONArray(targets))
            .put("sensitive", sensitive)
            .put("confirm", true)
        send("/projects/$projectId/env", "POST", json)
    }

    suspend fun deleteEnv(projectId: String, envId: String) {
        send("/projects/$projectId/env/$envId", "DELETE", JSONObject().put("confirm", true))
    }
}
