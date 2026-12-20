package com.jarvis.app.data

import com.jarvis.app.BuildConfig
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

data class ModelChoice(val provider: String, val model: String)
data class ProviderInfo(val id: String, val label: String, val keyConfigured: Boolean, val models: List<String>)

data class UsageInfo(
    val todayRequests: Int,
    val todayTokensIn: Long,
    val todayTokensOut: Long,
    val weekRequests: Int,
    val weekTokensIn: Long,
    val weekTokensOut: Long,
)

data class ModelsInfo(
    val primary: ModelChoice,
    val fallback: ModelChoice?,
    val providers: List<ProviderInfo>,
    val usage: Map<String, UsageInfo>,
    val maxTaskRetries: Int,
)

data class TestResult(val ok: Boolean, val message: String, val model: String?, val latencyMs: Long?)

/** Model selection, provider status and usage. API keys stay on the server; the app only sees whether they exist. */
class ModelsApi(private val http: AuthedHttp) {
    private val jsonType = "application/json".toMediaType()

    private fun base(): String {
        check(!BuildConfig.BACKEND_URL.contains("YOUR_BACKEND")) { "The backend URL is not configured in this build." }
        return BuildConfig.BACKEND_URL.trimEnd('/') + "/api/models"
    }

    private fun JSONObject.choice(name: String): ModelChoice? {
        val o = optJSONObject(name) ?: return null
        return ModelChoice(o.optString("provider"), o.optString("model"))
    }

    suspend fun load(): ModelsInfo {
        val url = base()
        val o = JSONObject(http.exec { token -> Request.Builder().url(url).header("Authorization", "Bearer $token").get().build() })
        val providers = o.optJSONArray("providers") ?: JSONArray()
        val usageJson = o.optJSONObject("usage") ?: JSONObject()
        val usage = buildMap {
            for (key in usageJson.keys()) {
                val u = usageJson.getJSONObject(key)
                put(
                    key,
                    UsageInfo(
                        todayRequests = u.optInt("todayRequests"),
                        todayTokensIn = u.optLong("todayTokensIn"),
                        todayTokensOut = u.optLong("todayTokensOut"),
                        weekRequests = u.optInt("weekRequests"),
                        weekTokensIn = u.optLong("weekTokensIn"),
                        weekTokensOut = u.optLong("weekTokensOut"),
                    ),
                )
            }
        }
        return ModelsInfo(
            primary = o.choice("primary") ?: ModelChoice("gemini", "gemini-2.5-flash"),
            fallback = o.choice("fallback"),
            providers = List(providers.length()) { i ->
                val p = providers.getJSONObject(i)
                val models = p.optJSONArray("models") ?: JSONArray()
                ProviderInfo(
                    id = p.optString("id"),
                    label = p.optString("label"),
                    keyConfigured = p.optBoolean("keyConfigured"),
                    models = List(models.length()) { models.optString(it) },
                )
            },
            usage = usage,
            maxTaskRetries = o.optInt("maxTaskRetries", 3),
        )
    }

    suspend fun save(primary: ModelChoice? = null, fallback: ModelChoice? = null, maxTaskRetries: Int? = null) {
        val url = base()
        val body = JSONObject()
        if (primary != null) body.put("primaryProvider", primary.provider).put("primaryModel", primary.model)
        if (fallback != null) body.put("fallbackProvider", fallback.provider).put("fallbackModel", fallback.model)
        if (maxTaskRetries != null) body.put("maxTaskRetries", maxTaskRetries)
        val payload = body.toString().toRequestBody(jsonType)
        http.exec { token -> Request.Builder().url(url).header("Authorization", "Bearer $token").patch(payload).build() }
    }

    suspend fun test(provider: String): TestResult {
        val url = "${base()}/test"
        val payload = JSONObject().put("provider", provider).toString().toRequestBody(jsonType)
        val o = JSONObject(http.exec { token -> Request.Builder().url(url).header("Authorization", "Bearer $token").post(payload).build() })
        return TestResult(
            ok = o.optBoolean("ok"),
            message = o.optString("message"),
            model = if (o.isNull("model")) null else o.optString("model").ifBlank { null },
            latencyMs = if (o.has("latencyMs")) o.optLong("latencyMs") else null,
        )
    }
}
