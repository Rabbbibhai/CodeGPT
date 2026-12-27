package com.jarvis.app.data

import android.content.Context
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit

/** Minimal service locator so every ViewModel shares one session and one set of HTTP clients. */
object Graph {
    @Volatile
    private var initialized = false

    lateinit var auth: AuthRepository
        private set
    lateinit var chatApi: ChatApi
        private set
    lateinit var conversations: ConversationRepository
        private set
    lateinit var memoryApi: MemoryApi
        private set
    lateinit var projects: ProjectRepository
        private set
    lateinit var github: GithubApi
        private set
    lateinit var agent: AgentApi
        private set
    lateinit var models: ModelsApi
        private set
    lateinit var vercel: VercelApi
        private set

    @Synchronized
    fun init(context: Context) {
        if (initialized) return
        val store = SessionStore(context.applicationContext)
        auth = AuthRepository(store)
        val base = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .callTimeout(30, TimeUnit.SECONDS)
            .build()
        // One agent step can run for up to a minute on the server (planning, writing files, fixing a build).
        val long = base.newBuilder()
            .readTimeout(75, TimeUnit.SECONDS)
            .callTimeout(80, TimeUnit.SECONDS)
            .build()
        // Artifact downloads can be tens of megabytes.
        val downloader = base.newBuilder()
            .readTimeout(60, TimeUnit.SECONDS)
            .callTimeout(0, TimeUnit.SECONDS)
            .build()
        val http = AuthedHttp(auth, base)
        chatApi = ChatApi(auth, base)
        conversations = ConversationRepository(auth, base)
        memoryApi = MemoryApi(http)
        projects = ProjectRepository(http)
        github = GithubApi(http)
        agent = AgentApi(AuthedHttp(auth, long), downloader)
        models = ModelsApi(http)
        vercel = VercelApi(http)
        initialized = true
    }
}
