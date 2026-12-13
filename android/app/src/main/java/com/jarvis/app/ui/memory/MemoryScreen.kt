package com.jarvis.app.ui.memory

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.jarvis.app.data.Graph
import com.jarvis.app.data.MemoryItem
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class MemoryUiState(
    val loading: Boolean = true,
    val error: String? = null,
    val core: List<MemoryItem> = emptyList(),
    val archive: List<MemoryItem> = emptyList(),
)

class MemoryViewModel : ViewModel() {
    private val _state = MutableStateFlow(MemoryUiState())
    val state: StateFlow<MemoryUiState> = _state.asStateFlow()

    /** Starts from an empty state so one account's memories are never shown to the next. */
    fun load() {
        _state.value = MemoryUiState(loading = true)
        viewModelScope.launch {
            try {
                val snapshot = Graph.memoryApi.load()
                _state.value = MemoryUiState(loading = false, core = snapshot.core, archive = snapshot.archive)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.value = MemoryUiState(loading = false, error = e.message ?: "Could not load memory.")
            }
        }
    }

    fun edit(id: String, text: String) = mutate { Graph.memoryApi.edit(id, text) }

    fun delete(id: String) = mutate { Graph.memoryApi.delete(id) }

    fun dismissError() {
        _state.update { it.copy(error = null) }
    }

    private fun mutate(action: suspend () -> Unit) {
        viewModelScope.launch {
            try {
                action()
                val snapshot = Graph.memoryApi.load()
                _state.update { it.copy(core = snapshot.core, archive = snapshot.archive, error = null) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(error = e.message ?: "Something went wrong.") }
            }
        }
    }
}

@Composable
fun MemoryScreen(vm: MemoryViewModel = viewModel()) {
    val state by vm.state.collectAsState()
    LaunchedEffect(Unit) { vm.load() }
    var editing by remember { mutableStateOf<MemoryItem?>(null) }
    var deleting by remember { mutableStateOf<MemoryItem?>(null) }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    "Everything JARVIS remembers about you. Memories are used automatically and are never shared with other accounts.",
                    modifier = Modifier.weight(1f),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                IconButton(onClick = vm::load) { Icon(Icons.Filled.Refresh, contentDescription = "Refresh") }
            }
        }
        state.error?.let { message ->
            item {
                Surface(color = androidx.compose.ui.graphics.Color(0xFF3A1D1D), shape = RoundedCornerShape(10.dp)) {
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
        if (state.loading) {
            item {
                Box(Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator()
                }
            }
        } else {
            item { SectionTitle("Core (${state.core.size})", "Preferences and standing instructions, used in every chat.") }
            if (state.core.isEmpty()) item { EmptyHint("Nothing yet. Try telling JARVIS \"remember that I prefer ...\".") }
            items(state.core, key = { it.id }) { MemoryCard(it, onEdit = { editing = it }, onDelete = { deleting = it }) }

            item { SectionTitle("Archive (${state.archive.size})", "Facts and decisions from conversations, recalled when relevant.") }
            if (state.archive.isEmpty()) item { EmptyHint("Nothing yet. These build up as you chat.") }
            items(state.archive, key = { it.id }) { MemoryCard(it, onEdit = { editing = it }, onDelete = { deleting = it }) }
        }
    }

    editing?.let { item ->
        var text by remember(item.id) { mutableStateOf(item.text) }
        AlertDialog(
            onDismissRequest = { editing = null },
            title = { Text("Edit memory") },
            text = {
                OutlinedTextField(value = text, onValueChange = { text = it.take(300) }, maxLines = 5)
            },
            confirmButton = {
                TextButton(
                    enabled = text.trim().length >= 4,
                    onClick = {
                        vm.edit(item.id, text)
                        editing = null
                    },
                ) { Text("Save") }
            },
            dismissButton = { TextButton(onClick = { editing = null }) { Text("Cancel") } },
        )
    }

    deleting?.let { item ->
        AlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text("Delete this memory?") },
            text = { Text("JARVIS will forget: \"${item.text}\"") },
            confirmButton = {
                TextButton(
                    onClick = {
                        vm.delete(item.id)
                        deleting = null
                    },
                ) { Text("Delete") }
            },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text("Cancel") } },
        )
    }
}

@Composable
private fun SectionTitle(title: String, subtitle: String) {
    Column(Modifier.padding(top = 8.dp)) {
        Text(title, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.primary)
        Text(subtitle, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun EmptyHint(text: String) {
    Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
private fun MemoryCard(item: MemoryItem, onEdit: () -> Unit, onDelete: () -> Unit) {
    Surface(
        color = MaterialTheme.colorScheme.surfaceVariant,
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(Modifier.padding(start = 14.dp, top = 6.dp, bottom = 6.dp, end = 2.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(item.text, style = MaterialTheme.typography.bodyMedium)
                Text(
                    listOfNotNull(item.kind, item.subject).joinToString(" \u2022 "),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            IconButton(onClick = onEdit) { Icon(Icons.Filled.Edit, contentDescription = "Edit", modifier = Modifier.size(20.dp)) }
            IconButton(onClick = onDelete) { Icon(Icons.Filled.Delete, contentDescription = "Delete", modifier = Modifier.size(20.dp)) }
        }
    }
}
