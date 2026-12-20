package com.jarvis.app.ui.models

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Remove
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.jarvis.app.data.Graph
import com.jarvis.app.data.ModelChoice
import com.jarvis.app.data.ModelsInfo
import com.jarvis.app.data.ProviderInfo
import com.jarvis.app.data.TestResult
import com.jarvis.app.data.UsageInfo
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class TestUi(val loading: Boolean = false, val result: TestResult? = null)

data class ModelsUiState(
    val loading: Boolean = true,
    val info: ModelsInfo? = null,
    val error: String? = null,
    val tests: Map<String, TestUi> = emptyMap(),
)

class ModelsViewModel : ViewModel() {
    private val _state = MutableStateFlow(ModelsUiState())
    val state: StateFlow<ModelsUiState> = _state.asStateFlow()
    private val api get() = Graph.models

    /** Starts empty so one account's settings are never shown to the next. */
    fun load() {
        _state.value = ModelsUiState(loading = true)
        viewModelScope.launch {
            try {
                val info = api.load()
                _state.value = ModelsUiState(loading = false, info = info)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.value = ModelsUiState(loading = false, error = e.message ?: "Could not load model settings.")
            }
        }
    }

    fun setPrimary(choice: ModelChoice) = change({ it.copy(primary = choice) }) { api.save(primary = choice) }

    fun setFallback(choice: ModelChoice) = change({ it.copy(fallback = choice) }) { api.save(fallback = choice) }

    fun setRetries(count: Int) = change({ it.copy(maxTaskRetries = count) }) { api.save(maxTaskRetries = count) }

    /** Updates the screen immediately, saves in the background, and reloads from the server if saving fails. */
    private fun change(optimistic: (ModelsInfo) -> ModelsInfo, save: suspend () -> Unit) {
        _state.update { s -> s.copy(info = s.info?.let(optimistic), error = null) }
        viewModelScope.launch {
            try {
                save()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val message = e.message ?: "Could not save."
                try {
                    val fresh = api.load()
                    _state.update { it.copy(info = fresh, error = message) }
                } catch (inner: Exception) {
                    _state.update { it.copy(error = message) }
                }
            }
        }
    }

    fun test(provider: String) {
        _state.update { s -> s.copy(tests = s.tests + (provider to TestUi(loading = true))) }
        viewModelScope.launch {
            val result = try {
                api.test(provider)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                TestResult(ok = false, message = e.message ?: "The test failed.", model = null, latencyMs = null)
            }
            _state.update { s -> s.copy(tests = s.tests + (provider to TestUi(loading = false, result = result))) }
        }
    }

    fun dismissError() {
        _state.update { it.copy(error = null) }
    }
}

@Composable
fun ModelsScreen(vm: ModelsViewModel = viewModel()) {
    val state by vm.state.collectAsState()
    LaunchedEffect(Unit) { vm.load() }
    val info = state.info

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    "Pick the model JARVIS answers with, and the one it switches to automatically when the first fails or hits its free-tier limit. API keys stay on the server.",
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
                        Text(message, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                        TextButton(onClick = vm::dismissError) { Text("Dismiss") }
                    }
                }
            }
        }
        if (state.loading) {
            item { Box(Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator() } }
        }
        if (info != null) {
            item { Section("Primary model", "Used for every chat reply.") }
            item { ModelPicker(info.providers, info.primary, vm::setPrimary) }
            item { Section("Fallback model", "Takes over automatically if the primary fails before it starts answering.") }
            item { ModelPicker(info.providers, info.fallback, vm::setFallback) }
            item { Section("Providers", "Connection status and recent usage.") }
            info.providers.forEach { provider ->
                item(key = provider.id) {
                    ProviderCard(provider, info.usage[provider.id], state.tests[provider.id]) { vm.test(provider.id) }
                }
            }
            item { RetryCard(info.maxTaskRetries, vm::setRetries) }
            item {
                Text(
                    "Free provider keys have rate limits and daily quotas, so usage can run out. Usage counts chat replies only. " +
                        "Memory upkeep and Agent Mode also use the models but are not counted yet.",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun Section(title: String, subtitle: String) {
    Column {
        Text(title, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.primary)
        Text(subtitle, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun ModelPicker(providers: List<ProviderInfo>, selected: ModelChoice?, onSelect: (ModelChoice) -> Unit) {
    Surface(color = MaterialTheme.colorScheme.surfaceVariant, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(vertical = 6.dp)) {
            providers.forEach { provider ->
                Text(
                    provider.label + if (provider.keyConfigured) "" else "  (no API key on the server)",
                    modifier = Modifier.padding(start = 14.dp, top = 6.dp),
                    style = MaterialTheme.typography.labelMedium,
                    color = if (provider.keyConfigured) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.error,
                )
                provider.models.forEach { model ->
                    val choice = ModelChoice(provider.id, model)
                    Row(
                        Modifier.fillMaxWidth().clickable { onSelect(choice) }.padding(horizontal = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        RadioButton(selected = selected == choice, onClick = { onSelect(choice) })
                        Text(model, style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
        }
    }
}

@Composable
private fun ProviderCard(provider: ProviderInfo, usage: UsageInfo?, test: TestUi?, onTest: () -> Unit) {
    Surface(color = MaterialTheme.colorScheme.surfaceVariant, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(provider.label, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                Text(
                    if (provider.keyConfigured) "API key configured" else "No API key",
                    style = MaterialTheme.typography.labelMedium,
                    color = if (provider.keyConfigured) Color(0xFF3FB950) else MaterialTheme.colorScheme.error,
                )
            }
            if (usage != null) {
                Text(
                    "Today: ${usage.todayRequests} replies \u2022 ${number(usage.todayTokensIn)} in / ${number(usage.todayTokensOut)} out tokens",
                    style = MaterialTheme.typography.bodySmall,
                )
                Text(
                    "Last 7 days: ${usage.weekRequests} replies \u2022 ${number(usage.weekTokensIn)} in / ${number(usage.weekTokensOut)} out tokens",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                OutlinedButton(onClick = onTest, enabled = test?.loading != true && provider.keyConfigured) { Text("Test connection") }
                Spacer(Modifier.width(10.dp))
                if (test?.loading == true) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
            }
            test?.result?.let { r ->
                Text(
                    buildString {
                        append(r.message)
                        if (r.ok && r.latencyMs != null) append(" (${r.latencyMs} ms${r.model?.let { ", $it" } ?: ""})")
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = if (r.ok) Color(0xFF3FB950) else MaterialTheme.colorScheme.error,
                )
            }
        }
    }
}

@Composable
private fun RetryCard(value: Int, onChange: (Int) -> Unit) {
    Surface(color = MaterialTheme.colorScheme.surfaceVariant, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
        Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Agent fix attempts", style = MaterialTheme.typography.titleSmall)
                Text(
                    "How many times Agent Mode may repair a failing build before it stops.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            IconButton(onClick = { onChange(value - 1) }, enabled = value > 0) { Icon(Icons.Filled.Remove, contentDescription = "Fewer") }
            Text("$value", style = MaterialTheme.typography.titleMedium)
            IconButton(onClick = { onChange(value + 1) }, enabled = value < 5) { Icon(Icons.Filled.Add, contentDescription = "More") }
        }
    }
}

private fun number(n: Long): String = String.format("%,d", n)
