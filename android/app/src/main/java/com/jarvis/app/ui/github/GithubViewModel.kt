package com.jarvis.app.ui.github

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.jarvis.app.data.Branch
import com.jarvis.app.data.Graph
import com.jarvis.app.data.Issue
import com.jarvis.app.data.JobLog
import com.jarvis.app.data.PullRequest
import com.jarvis.app.data.Repo
import com.jarvis.app.data.RepoEntry
import com.jarvis.app.data.FileContent
import com.jarvis.app.data.Run
import com.jarvis.app.data.RunDetail
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class ConnectState(val userCode: String, val verificationUri: String)

data class GithubUiState(
    val loading: Boolean = true,
    val login: String? = null,
    val error: String? = null,
    val connect: ConnectState? = null,
    val repos: List<Repo> = emptyList(),
    val reposLoading: Boolean = false,
    // selected repository
    val selected: Repo? = null,
    val tab: Int = 0,
    val path: String = "",
    val entries: List<RepoEntry>? = null,
    val file: FileContent? = null,
    val contentLoading: Boolean = false,
    val branches: List<Branch>? = null,
    val prs: List<PullRequest>? = null,
    val issues: List<Issue>? = null,
    val runs: List<Run>? = null,
    val tabLoading: Boolean = false,
    val runDetail: RunDetail? = null,
    val runDetailLoading: Boolean = false,
    val jobLog: Pair<Long, JobLog>? = null,
)

class GithubViewModel : ViewModel() {
    private val _state = MutableStateFlow(GithubUiState())
    val state: StateFlow<GithubUiState> = _state.asStateFlow()

    private var pollJob: Job? = null
    private val api get() = Graph.github

    private fun guarded(onFail: (() -> Unit)? = null, block: suspend () -> Unit) {
        viewModelScope.launch {
            try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                onFail?.invoke()
                _state.update { it.copy(error = e.message ?: "Something went wrong.") }
            }
        }
    }

    /** Starts from an empty state so one account's data is never shown to the next. */
    fun load() {
        pollJob?.cancel()
        _state.value = GithubUiState(loading = true)
        guarded(onFail = { _state.update { it.copy(loading = false) } }) {
            val login = api.connectedLogin()
            _state.update { it.copy(loading = false, login = login) }
            if (login != null) loadRepos()
        }
    }

    // ---------- connecting ----------

    fun connect() {
        pollJob?.cancel()
        _state.update { it.copy(error = null) }
        pollJob = viewModelScope.launch {
            try {
                val start = api.startConnect()
                _state.update { it.copy(connect = ConnectState(start.userCode, start.verificationUri)) }
                var interval = start.interval
                val deadline = System.currentTimeMillis() + start.expiresIn * 1000L
                while (System.currentTimeMillis() < deadline) {
                    delay(interval * 1000L)
                    val result = api.poll(start.deviceCode)
                    when (result.status) {
                        "connected" -> {
                            _state.update { it.copy(connect = null, login = result.login ?: "GitHub") }
                            loadRepos()
                            return@launch
                        }
                        "slow_down" -> interval = result.interval ?: (interval + 5)
                        "denied" -> {
                            _state.update { it.copy(connect = null, error = "GitHub sign-in was denied.") }
                            return@launch
                        }
                        "expired" -> break
                        else -> Unit
                    }
                }
                _state.update { it.copy(connect = null, error = "The code expired. Tap Connect to get a new one.") }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(connect = null, error = e.message ?: "Could not connect to GitHub.") }
            }
        }
    }

    fun cancelConnect() {
        pollJob?.cancel()
        _state.update { it.copy(connect = null) }
    }

    fun disconnect() {
        guarded {
            api.disconnect()
            _state.value = GithubUiState(loading = false)
        }
    }

    // ---------- repositories ----------

    fun loadRepos() {
        guarded(onFail = { _state.update { it.copy(reposLoading = false) } }) {
            _state.update { it.copy(reposLoading = true) }
            val repos = api.repos()
            _state.update { it.copy(repos = repos, reposLoading = false) }
        }
    }

    fun createRepo(name: String, isPrivate: Boolean, description: String) {
        guarded {
            api.createRepo(name, isPrivate, description)
            loadRepos()
        }
    }

    fun select(repo: Repo) {
        _state.update {
            it.copy(
                selected = repo, tab = 0, path = "", entries = null, file = null,
                branches = null, prs = null, issues = null, runs = null,
                runDetail = null, jobLog = null, error = null,
            )
        }
        open("")
    }

    /** Opens a folder or a file. Folders replace the listing, files open the viewer. */
    fun open(path: String) {
        val repo = _state.value.selected ?: return
        guarded(onFail = { _state.update { it.copy(contentLoading = false) } }) {
            _state.update { it.copy(contentLoading = true, error = null) }
            val contents = api.contents(repo.fullName, path)
            _state.update { s ->
                if (s.selected?.fullName != repo.fullName) {
                    s
                } else if (contents.entries != null) {
                    s.copy(contentLoading = false, path = path, entries = contents.entries, file = null)
                } else {
                    s.copy(contentLoading = false, file = contents.file)
                }
            }
        }
    }

    fun back() {
        val s = _state.value
        when {
            s.runDetail != null || s.runDetailLoading -> closeRun()
            s.file != null -> _state.update { it.copy(file = null) }
            s.selected != null && s.tab == 0 && s.path.isNotEmpty() -> open(s.path.substringBeforeLast('/', ""))
            s.selected != null -> _state.update { it.copy(selected = null, file = null, entries = null) }
        }
    }

    fun selectTab(index: Int) {
        _state.update { it.copy(tab = index) }
        ensureTab(index, force = false)
    }

    fun refreshTab() {
        val s = _state.value
        if (s.tab == 0) open(s.path) else ensureTab(s.tab, force = true)
    }

    private fun ensureTab(index: Int, force: Boolean) {
        val repo = _state.value.selected ?: return
        val s = _state.value
        val needed = when (index) {
            1 -> force || s.branches == null
            2 -> force || s.prs == null
            3 -> force || s.issues == null
            4 -> force || s.runs == null
            else -> false
        }
        if (!needed) return
        guarded(onFail = { _state.update { it.copy(tabLoading = false) } }) {
            _state.update { it.copy(tabLoading = true, error = null) }
            when (index) {
                1 -> { val v = api.branches(repo.fullName); _state.update { it.copy(branches = v) } }
                2 -> { val v = api.pullRequests(repo.fullName); _state.update { it.copy(prs = v) } }
                3 -> { val v = api.issues(repo.fullName); _state.update { it.copy(issues = v) } }
                4 -> { val v = api.runs(repo.fullName); _state.update { it.copy(runs = v) } }
            }
            _state.update { it.copy(tabLoading = false) }
        }
    }

    // ---------- Actions runs ----------

    fun openRun(run: Run) {
        val repo = _state.value.selected ?: return
        _state.update { it.copy(runDetailLoading = true, runDetail = null, jobLog = null) }
        guarded(onFail = { _state.update { it.copy(runDetailLoading = false) } }) {
            val detail = api.runDetail(repo.fullName, run.id)
            _state.update { it.copy(runDetail = detail, runDetailLoading = false) }
        }
    }

    fun closeRun() {
        _state.update { it.copy(runDetail = null, runDetailLoading = false, jobLog = null) }
    }

    fun loadJobLog(jobId: Long) {
        val repo = _state.value.selected ?: return
        guarded {
            val log = api.jobLog(repo.fullName, jobId)
            _state.update { it.copy(jobLog = jobId to log) }
        }
    }

    fun dismissError() {
        _state.update { it.copy(error = null) }
    }
}
