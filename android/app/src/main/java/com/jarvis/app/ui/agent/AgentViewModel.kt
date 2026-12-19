package com.jarvis.app.ui.agent

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.jarvis.app.data.AgentListItem
import com.jarvis.app.data.AgentTask
import com.jarvis.app.data.Graph
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.io.File

sealed interface ApkState {
    data object Idle : ApkState
    data object Downloading : ApkState
    data class Ready(val file: File) : ApkState
    data class Failed(val message: String) : ApkState
}

data class AgentUiState(
    val tasks: List<AgentListItem> = emptyList(),
    val listLoading: Boolean = false,
    val detail: AgentTask? = null,
    val planning: Boolean = false,
    val busy: Boolean = false,
    val running: Boolean = false,
    val error: String? = null,
    val previewPath: String? = null,
    val previewText: String? = null,
    val previewLoading: Boolean = false,
    val apk: ApkState = ApkState.Idle,
)

class AgentViewModel : ViewModel() {
    private val _state = MutableStateFlow(AgentUiState())
    val state: StateFlow<AgentUiState> = _state.asStateFlow()

    private var driveJob: Job? = null
    private var boundUser: String? = null
    private val api get() = Graph.agent

    /** Clears everything when a different account signs in on this device. */
    fun bindUser(user: String?) {
        if (user == boundUser) return
        boundUser = user
        driveJob?.cancel()
        _state.value = AgentUiState()
    }

    fun loadList() {
        viewModelScope.launch {
            _state.update { it.copy(listLoading = true) }
            try {
                val tasks = api.list()
                _state.update { it.copy(tasks = tasks, listLoading = false) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(listLoading = false, error = e.message ?: "Could not load tasks.") }
            }
        }
    }

    fun submit(goal: String) {
        val text = goal.trim()
        if (text.length < 5 || _state.value.planning) return
        viewModelScope.launch {
            _state.update { it.copy(planning = true, error = null) }
            try {
                val task = api.create(text)
                _state.update { it.copy(planning = false, detail = task, apk = ApkState.Idle) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(planning = false, error = e.message ?: "Could not plan the task.") }
            }
            loadList()
        }
    }

    fun open(id: String) {
        viewModelScope.launch {
            _state.update { it.copy(busy = true, error = null, apk = ApkState.Idle) }
            try {
                val task = api.get(id)
                _state.update { it.copy(busy = false, detail = task) }
                if (task.status == "running") drive(task.id)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(busy = false, error = e.message ?: "Could not open the task.") }
            }
        }
    }

    fun closeDetail() {
        driveJob?.cancel()
        _state.update { it.copy(detail = null, running = false, previewPath = null, previewText = null) }
        loadList()
    }

    fun approve(gate: String) {
        val task = _state.value.detail ?: return
        if (_state.value.busy) return
        viewModelScope.launch {
            _state.update { it.copy(busy = true, error = null) }
            try {
                val updated = api.approve(task.id, gate)
                _state.update { it.copy(busy = false, detail = updated) }
                if (updated.status == "running") drive(updated.id)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(busy = false, error = e.message ?: "Could not approve.") }
            }
        }
    }

    fun cancel() {
        val task = _state.value.detail ?: return
        driveJob?.cancel()
        viewModelScope.launch {
            _state.update { it.copy(busy = true, running = false, error = null) }
            try {
                val updated = api.cancel(task.id)
                _state.update { it.copy(busy = false, detail = updated) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(busy = false, error = e.message ?: "Could not cancel.") }
            }
            loadList()
        }
    }

    fun delete(id: String) {
        viewModelScope.launch {
            try {
                api.delete(id)
                _state.update { s -> s.copy(detail = if (s.detail?.id == id) null else s.detail) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(error = e.message ?: "Could not delete the task.") }
            }
            loadList()
        }
    }

    fun resume() {
        val task = _state.value.detail ?: return
        if (task.status == "running" && !_state.value.running) drive(task.id)
    }

    /**
     * Repeatedly asks the backend to run the next bounded step of a task. The backend decides what to do;
     * this loop only keeps calling it, waiting when the backend says a build is still running.
     */
    private fun drive(id: String) {
        driveJob?.cancel()
        driveJob = viewModelScope.launch {
            _state.update { it.copy(running = true, error = null) }
            try {
                while (true) {
                    val current = _state.value.detail
                    if (current == null || current.id != id || current.status != "running") break
                    val updated = api.step(id)
                    _state.update { s -> if (s.detail?.id == id) s.copy(detail = updated) else s }
                    when (updated.next) {
                        "continue" -> delay(300)
                        "wait" -> delay((updated.retryAfterSec ?: 5).coerceIn(2, 60) * 1000L)
                        else -> break
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(error = (e.message ?: "Connection problem.") + " Tap Resume to continue.") }
            } finally {
                _state.update { it.copy(running = false) }
                loadList()
            }
        }
    }

    fun openPreview(path: String) {
        val task = _state.value.detail ?: return
        _state.update { it.copy(previewPath = path, previewText = null, previewLoading = true) }
        viewModelScope.launch {
            try {
                val text = api.preview(task.id, path)
                _state.update { s -> if (s.previewPath == path) s.copy(previewText = text, previewLoading = false) else s }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(previewLoading = false, previewText = "Could not load the preview: ${e.message}") }
            }
        }
    }

    fun closePreview() {
        _state.update { it.copy(previewPath = null, previewText = null, previewLoading = false) }
    }

    fun downloadApk(cacheDir: File) {
        val task = _state.value.detail ?: return
        val repo = task.repo?.fullName ?: return
        val artifactId = task.artifactId ?: return
        if (_state.value.apk is ApkState.Downloading) return
        viewModelScope.launch {
            _state.update { it.copy(apk = ApkState.Downloading) }
            try {
                val file = api.downloadApk(cacheDir, repo, artifactId)
                _state.update { it.copy(apk = ApkState.Ready(file)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(apk = ApkState.Failed(e.message ?: "The download failed.")) }
            }
        }
    }

    fun dismissError() {
        _state.update { it.copy(error = null) }
    }
}
