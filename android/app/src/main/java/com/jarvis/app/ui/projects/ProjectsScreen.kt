package com.jarvis.app.ui.projects

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.jarvis.app.data.Graph
import com.jarvis.app.data.Project
import com.jarvis.app.data.ProjectMemory
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class ProjectsUiState(
    val loading: Boolean = true,
    val error: String? = null,
    val note: String? = null,
    val projects: List<Project> = emptyList(),
    val memories: Map<String, ProjectMemory> = emptyMap(),
)

class ProjectsViewModel : ViewModel() {
    private val _state = MutableStateFlow(ProjectsUiState())
    val state: StateFlow<ProjectsUiState> = _state.asStateFlow()

    /** Starts empty so one account's projects are never shown to the next. */
    fun load() {
        _state.value = ProjectsUiState(loading = true)
        refresh()
    }

    private fun refresh() {
        viewModelScope.launch {
            try {
                val projects = Graph.projects.list()
                _state.update { it.copy(loading = false, projects = projects, error = null) }
                // Memory comes from the backend; if it is unreachable the project list still works.
                try {
                    val snapshot = Graph.memoryApi.load()
                    val memories = snapshot.projects.mapNotNull { p -> p.memory?.let { p.id to it } }.toMap()
                    _state.update { it.copy(memories = memories, note = null) }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    _state.update { it.copy(note = "Project memory is unavailable right now: ${e.message}") }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(loading = false, error = e.message ?: "Could not load projects.") }
            }
        }
    }

    fun create(name: String, repo: String) = mutate { Graph.projects.create(name, repo) }

    fun rename(id: String, name: String) = mutate { Graph.projects.rename(id, name) }

    fun delete(id: String) = mutate { Graph.projects.delete(id) }

    fun clearMemory(id: String) = mutate { Graph.projects.clearMemory(id) }

    fun dismissError() {
        _state.update { it.copy(error = null) }
    }

    private fun mutate(action: suspend () -> Unit) {
        viewModelScope.launch {
            try {
                action()
                refresh()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(error = e.message ?: "Something went wrong.") }
            }
        }
    }
}

@Composable
fun ProjectsScreen(vm: ProjectsViewModel = viewModel()) {
    val state by vm.state.collectAsState()
    LaunchedEffect(Unit) { vm.load() }
    var adding by remember { mutableStateOf(false) }
    var renaming by remember { mutableStateOf<Project?>(null) }
    var deleting by remember { mutableStateOf<Project?>(null) }
    var clearing by remember { mutableStateOf<Project?>(null) }

    Box(Modifier.fillMaxSize()) {
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 96.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            item {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        "Mention a project by name in chat and JARVIS loads its memory automatically. Memory updates every few messages, then tap refresh.",
                        modifier = Modifier.weight(1f),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    IconButton(onClick = vm::load) { Icon(Icons.Filled.Refresh, contentDescription = "Refresh") }
                }
            }
            state.error?.let { message ->
                item {
                    Surface(color = Color(0xFF3A1D1D), shape = RoundedCornerShape(10.dp)) {
                        Row(Modifier.padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                message,
                                modifier = Modifier.weight(1f),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.error,
                            )
                            TextButton(onClick = vm::dismissError) { Text("Dismiss") }
                        }
                    }
                }
            }
            state.note?.let { message ->
                item {
                    Text(message, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                }
            }
            when {
                state.loading -> item {
                    Box(Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator()
                    }
                }
                state.projects.isEmpty() -> item {
                    Text(
                        "No projects yet. Tap + to add one.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                else -> items(state.projects, key = { it.id }) { project ->
                    ProjectCard(
                        project = project,
                        memory = state.memories[project.id],
                        onRename = { renaming = project },
                        onClear = { clearing = project },
                        onDelete = { deleting = project },
                    )
                }
            }
        }

        FloatingActionButton(
            onClick = { adding = true },
            modifier = Modifier.align(Alignment.BottomEnd).padding(16.dp),
        ) {
            Icon(Icons.Filled.Add, contentDescription = "Add project")
        }
    }

    if (adding) {
        var name by remember { mutableStateOf("") }
        var repo by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { adding = false },
            title = { Text("New project") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = name,
                        onValueChange = { name = it.take(80) },
                        label = { Text("Name") },
                        supportingText = { Text("At least 3 characters, so JARVIS recognizes it in chat.") },
                        singleLine = true,
                    )
                    OutlinedTextField(
                        value = repo,
                        onValueChange = { repo = it.take(140) },
                        label = { Text("GitHub repo (optional)") },
                        placeholder = { Text("owner/name") },
                        singleLine = true,
                    )
                }
            },
            confirmButton = {
                TextButton(
                    enabled = name.trim().length >= 3,
                    onClick = {
                        vm.create(name, repo)
                        adding = false
                    },
                ) { Text("Create") }
            },
            dismissButton = { TextButton(onClick = { adding = false }) { Text("Cancel") } },
        )
    }

    renaming?.let { project ->
        var name by remember(project.id) { mutableStateOf(project.name) }
        AlertDialog(
            onDismissRequest = { renaming = null },
            title = { Text("Rename project") },
            text = { OutlinedTextField(value = name, onValueChange = { name = it.take(80) }, singleLine = true) },
            confirmButton = {
                TextButton(
                    enabled = name.trim().length >= 3,
                    onClick = {
                        vm.rename(project.id, name)
                        renaming = null
                    },
                ) { Text("Save") }
            },
            dismissButton = { TextButton(onClick = { renaming = null }) { Text("Cancel") } },
        )
    }

    clearing?.let { project ->
        AlertDialog(
            onDismissRequest = { clearing = null },
            title = { Text("Clear project memory?") },
            text = { Text("JARVIS will forget what it learned about \"${project.name}\". The project itself is kept.") },
            confirmButton = {
                TextButton(
                    onClick = {
                        vm.clearMemory(project.id)
                        clearing = null
                    },
                ) { Text("Clear") }
            },
            dismissButton = { TextButton(onClick = { clearing = null }) { Text("Cancel") } },
        )
    }

    deleting?.let { project ->
        AlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text("Delete project?") },
            text = {
                Text("\"${project.name}\" and its memory will be deleted. Your conversations are kept.")
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        vm.delete(project.id)
                        deleting = null
                    },
                ) { Text("Delete") }
            },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text("Cancel") } },
        )
    }
}

private fun memorySummary(memory: ProjectMemory?): String {
    if (memory == null || memory.isEmpty) return "No memory yet"
    val parts = mutableListOf<String>()
    if (memory.stack != null) parts.add("stack")
    if (memory.decisions.isNotEmpty()) parts.add("${memory.decisions.size} decisions")
    if (memory.todo.isNotEmpty()) parts.add("${memory.todo.size} pending")
    if (memory.done.isNotEmpty()) parts.add("${memory.done.size} done")
    if (memory.errors.isNotEmpty()) parts.add("${memory.errors.size} errors")
    if (listOf(memory.arch, memory.status, memory.deploy, memory.repo).any { it != null }) parts.add("details")
    if (parts.isEmpty()) parts.add("saved")
    return "Memory: " + parts.joinToString(" \u2022 ")
}

@Composable
private fun ProjectCard(
    project: Project,
    memory: ProjectMemory?,
    onRename: () -> Unit,
    onClear: () -> Unit,
    onDelete: () -> Unit,
) {
    val hasMemory = memory != null && !memory.isEmpty
    // Opens by itself once memory exists, so what JARVIS learned is visible without hunting for it.
    var expanded by remember(project.id, hasMemory) { mutableStateOf(hasMemory) }
    Surface(
        color = MaterialTheme.colorScheme.surfaceVariant,
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(14.dp)) {
            Row(
                Modifier.fillMaxWidth().clickable { expanded = !expanded },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(project.name, style = MaterialTheme.typography.titleMedium)
                    project.repo?.let {
                        Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Text(
                        memorySummary(memory),
                        style = MaterialTheme.typography.labelSmall,
                        color = if (hasMemory) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Icon(
                    if (expanded) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore,
                    contentDescription = if (expanded) "Collapse" else "Expand",
                )
            }
            if (expanded) {
                Spacer(Modifier.height(10.dp))
                if (memory == null || memory.isEmpty) {
                    Text(
                        "It builds up as you chat about this project by name.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                } else {
                    MemoryDetails(memory)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    TextButton(onClick = onRename) { Text("Rename") }
                    if (memory != null && !memory.isEmpty) TextButton(onClick = onClear) { Text("Clear memory") }
                    TextButton(onClick = onDelete) { Text("Delete") }
                }
            }
        }
    }
}

@Composable
private fun MemoryDetails(memory: ProjectMemory) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Field("Stack", memory.stack)
        Field("Architecture", memory.arch)
        Field("Status", memory.status)
        Field("Deployment", memory.deploy)
        Field("Repository", memory.repo)
        Items("Decisions", memory.decisions)
        Items("Completed", memory.done)
        Items("Pending", memory.todo)
        Items("Known errors", memory.errors)
        Items("Files", memory.files)
    }
}

@Composable
private fun Field(label: String, value: String?) {
    if (value == null) return
    Column {
        Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
        Text(value, style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
private fun Items(label: String, values: List<String>) {
    if (values.isEmpty()) return
    Column {
        Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
        values.forEach { Text("\u2022 $it", style = MaterialTheme.typography.bodySmall) }
    }
}
