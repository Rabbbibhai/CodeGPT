package com.jarvis.app.ui.agent

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.jarvis.app.data.AgentListItem
import com.jarvis.app.data.AgentTask
import com.jarvis.app.data.ApkInstaller
import com.jarvis.app.data.InstallResult
import com.jarvis.app.ui.chat.highlight

private val Green = Color(0xFF3FB950)
private val Red = Color(0xFFF85149)
private val Amber = Color(0xFFD29922)

@Composable
fun AgentScreen(vm: AgentViewModel) {
    val state by vm.state.collectAsState()
    LaunchedEffect(Unit) { vm.loadList() }
    BackHandler(enabled = state.detail != null) { vm.closeDetail() }
    val detail = state.detail

    Column(Modifier.fillMaxSize()) {
        state.error?.let { message ->
            Surface(color = Color(0xFF3A1D1D), modifier = Modifier.fillMaxWidth()) {
                Row(Modifier.padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        message,
                        modifier = Modifier.weight(1f),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error,
                    )
                    if (detail?.status == "running" && !state.running) TextButton(onClick = vm::resume) { Text("Resume") }
                    TextButton(onClick = vm::dismissError) { Text("Dismiss") }
                }
            }
        }
        if (detail == null) AgentHome(vm, state) else TaskDetail(vm, state, detail)
    }

    if (state.previewPath != null) PreviewDialog(vm, state)
}

// ------------------------------------------------------------------ home

@Composable
private fun AgentHome(vm: AgentViewModel, state: AgentUiState) {
    var goal by rememberSaveable { mutableStateOf("") }
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item {
            Text(
                "Describe a coding task. JARVIS plans it, asks for your approval, writes the files, commits them to GitHub, " +
                    "builds with GitHub Actions and fixes failures. Nothing is created or committed until you approve.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        item {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    value = goal,
                    onValueChange = { goal = it.take(4000) },
                    modifier = Modifier.fillMaxWidth(),
                    enabled = !state.planning,
                    placeholder = {
                        Text("e.g. Create an Android music app called Shuno with a home screen and a player screen, push it to GitHub and build the APK")
                    },
                    minLines = 3,
                    maxLines = 6,
                )
                Button(
                    onClick = { vm.submit(goal) },
                    enabled = goal.trim().length >= 5 && !state.planning,
                ) { Text(if (state.planning) "Planning\u2026" else "Plan it") }
                if (state.planning) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                        Spacer(Modifier.width(8.dp))
                        Text("Planning can take up to a minute\u2026", style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }
        item {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("History", style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                IconButton(onClick = vm::loadList) { Icon(Icons.Filled.Refresh, contentDescription = "Refresh") }
            }
        }
        if (state.tasks.isEmpty() && !state.listLoading) {
            item { Text("No tasks yet.", color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
        items(state.tasks, key = { it.id }) { task -> TaskCard(task) { vm.open(task.id) } }
    }
}

@Composable
private fun TaskCard(task: AgentListItem, onClick: () -> Unit) {
    Surface(
        color = MaterialTheme.colorScheme.surfaceVariant,
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier.fillMaxWidth().clickable(onClick = onClick),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(task.goal, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    statusLabel(task.status),
                    style = MaterialTheme.typography.labelMedium,
                    color = statusColor(task.status),
                    modifier = Modifier.weight(1f),
                )
                Text(task.updatedAt.take(10), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

// ------------------------------------------------------------------ detail

@Composable
private fun TaskDetail(vm: AgentViewModel, state: AgentUiState, task: AgentTask) {
    val active = task.status == "planning" || task.status == "awaiting_approval" || task.status == "running"
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(task.goal, style = MaterialTheme.typography.titleMedium)
                Text(statusLabel(task.status), style = MaterialTheme.typography.labelLarge, color = statusColor(task.status))
                task.summary?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            }
        }

        if (task.status == "awaiting_approval" && task.phase == "plan_approval") item { PlanGate(vm, state, task) }
        if (task.status == "awaiting_approval" && task.phase == "changes_approval") item { ChangesGate(vm, state, task) }
        if (task.status == "awaiting_approval" && task.phase == "retry_approval") item { RetryGate(vm, state, task) }
        if (task.status == "running") item { RunningCard(vm, state, task) }
        if (task.status == "succeeded") {
            item {
                Panel("Done") {
                    Text(task.resultSummary ?: "The task finished.", style = MaterialTheme.typography.bodySmall)
                    if (task.kind == "android_app" && task.artifactId != null && task.repo?.fullName != null) {
                        ApkSection(vm, state)
                    }
                }
            }
        }
        if (task.status == "failed") {
            item {
                Panel("The task stopped") {
                    Text(task.errorSummary ?: "Something went wrong.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                    Text(
                        "Anything already committed stays in your repository. Nothing is reported as finished unless GitHub confirmed it.",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        if (task.status == "cancelled") item { Panel("Stopped") { Text("This task was stopped. Anything already committed stays in your repository.", style = MaterialTheme.typography.bodySmall) } }

        if (task.steps.isNotEmpty()) {
            item {
                Panel("Progress") {
                    task.steps.forEach { step ->
                        Row(verticalAlignment = Alignment.Top) {
                            Text(
                                when (step.state) {
                                    "done" -> "\u2713"
                                    "active" -> "\u25CF"
                                    "stopped" -> "\u2715"
                                    else -> "\u25CB"
                                },
                                color = when (step.state) {
                                    "done" -> Green
                                    "active" -> MaterialTheme.colorScheme.primary
                                    "stopped" -> Red
                                    else -> MaterialTheme.colorScheme.onSurfaceVariant
                                },
                                modifier = Modifier.width(24.dp),
                            )
                            Column {
                                Text(step.title, style = MaterialTheme.typography.bodyMedium)
                                if (step.state == "active" || step.state == "stopped") {
                                    Text(step.detail, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                            }
                        }
                    }
                }
            }
        }

        if (task.events.isNotEmpty()) {
            item {
                Panel("Activity") {
                    task.events.takeLast(20).forEach { e ->
                        Text(
                            "${e.kind}  ${e.summary}",
                            style = MaterialTheme.typography.labelSmall,
                            fontFamily = FontFamily.Monospace,
                            color = if (e.kind == "error") MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }

        item {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (active) {
                    TextButton(onClick = vm::cancel, enabled = !state.busy) { Text("Cancel task") }
                } else {
                    TextButton(onClick = { vm.delete(task.id) }) { Text("Delete from history") }
                }
                TextButton(onClick = vm::closeDetail) { Text("Back") }
            }
        }
    }
}

@Composable
private fun Panel(title: String, content: @Composable () -> Unit) {
    Surface(color = MaterialTheme.colorScheme.surfaceVariant, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(title, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)
            content()
        }
    }
}

@Composable
private fun PlanGate(vm: AgentViewModel, state: AgentUiState, task: AgentTask) {
    Panel("Review the plan") {
        val repo = task.repo
        Text(
            if (repo?.create == true) {
                "New ${if (repo.isPrivate) "private" else "public"} repository: ${repo.name}"
            } else {
                "Existing repository: ${repo?.fullName}"
            },
            style = MaterialTheme.typography.bodyMedium,
        )
        Text("Branch: ${task.branch}", style = MaterialTheme.typography.bodySmall)
        Text("Planned files (${task.files.size}):", style = MaterialTheme.typography.labelMedium)
        task.files.forEach { f ->
            Text("\u2022 ${f.path} \u2014 ${f.purpose}", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Text(
            "Approving lets JARVIS write these files. You will review every file before anything is committed.",
            style = MaterialTheme.typography.labelSmall,
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = { vm.approve("plan") }, enabled = !state.busy) { Text("Approve plan") }
            OutlinedButton(onClick = vm::cancel, enabled = !state.busy) { Text("Reject") }
        }
    }
}

@Composable
private fun ChangesGate(vm: AgentViewModel, state: AgentUiState, task: AgentTask) {
    Panel("Review the changes") {
        Text(
            "${task.pendingFiles.size} file(s) will be committed to ${task.repo?.fullName ?: task.repo?.name} on branch ${task.branch}. Tap a file to read it.",
            style = MaterialTheme.typography.bodySmall,
        )
        if (task.overwrites.isNotEmpty()) {
            Text(
                "Warning: ${task.overwrites.size} existing file(s) will be overwritten: ${task.overwrites.take(6).joinToString(", ")}",
                style = MaterialTheme.typography.labelMedium,
                color = Amber,
            )
        }
        task.pendingFiles.forEach { f ->
            Row(
                Modifier.fillMaxWidth().clickable { vm.openPreview(f.path) }.padding(vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(f.path, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text("${f.chars} chars", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = { vm.approve("changes") }, enabled = !state.busy) { Text("Approve and commit") }
            OutlinedButton(onClick = vm::cancel, enabled = !state.busy) { Text("Reject") }
        }
    }
}

@Composable
private fun RetryGate(vm: AgentViewModel, state: AgentUiState, task: AgentTask) {
    Panel("The build still fails") {
        Text(
            "JARVIS has made ${task.retryCount} automatic fix attempt(s) and the build is still failing. Do you want it to keep trying?",
            style = MaterialTheme.typography.bodyMedium,
        )
        task.events.lastOrNull { it.kind == "fix" }?.let {
            Text("Last fix: ${it.summary}", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Text(
            "Each attempt uses some of your free AI quota and GitHub Actions minutes. JARVIS stops for good after 15 fix attempts in total.",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = { vm.approve("retry") }, enabled = !state.busy) { Text("Keep trying") }
            OutlinedButton(onClick = vm::cancel, enabled = !state.busy) { Text("Stop here") }
        }
    }
}

@Composable
private fun RunningCard(vm: AgentViewModel, state: AgentUiState, task: AgentTask) {
    Panel("Working") {
        if (state.running) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                Spacer(Modifier.width(8.dp))
                Text(
                    task.events.lastOrNull()?.summary ?: "Starting\u2026",
                    style = MaterialTheme.typography.bodySmall,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Text(
                "Keep this screen open while JARVIS works. Builds on GitHub can take several minutes.",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        } else {
            Text("Paused. The task continues from where it stopped.", style = MaterialTheme.typography.bodySmall)
            Button(onClick = vm::resume) { Text("Resume") }
        }
    }
}

@Composable
private fun ApkSection(vm: AgentViewModel, state: AgentUiState) {
    val context = LocalContext.current
    var hint by remember { mutableStateOf<String?>(null) }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        when (val apk = state.apk) {
            ApkState.Idle -> Button(onClick = { vm.downloadApk(context.cacheDir) }) { Text("Download APK") }
            ApkState.Downloading -> Row(verticalAlignment = Alignment.CenterVertically) {
                CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                Spacer(Modifier.width(8.dp))
                Text("Downloading from GitHub\u2026", style = MaterialTheme.typography.bodySmall)
            }
            is ApkState.Ready -> Button(
                onClick = {
                    hint = if (ApkInstaller.install(context, apk.file) == InstallResult.NeedsPermission) {
                        "Allow JARVIS to install apps on the settings page that opened, come back, then tap Install again."
                    } else {
                        null
                    }
                },
            ) { Text("Install APK") }
            is ApkState.Failed -> {
                Text(apk.message, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                Button(onClick = { vm.downloadApk(context.cacheDir) }) { Text("Try again") }
            }
        }
        hint?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
        Text(
            "Debug builds are signed with a temporary key. To install a newer build of the same app, uninstall the old one first.",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun PreviewDialog(vm: AgentViewModel, state: AgentUiState) {
    val path = state.previewPath ?: return
    AlertDialog(
        onDismissRequest = vm::closePreview,
        title = { Text(path, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis) },
        text = {
            val text = state.previewText
            Box(
                Modifier.heightIn(max = 420.dp)
                    .verticalScroll(rememberScrollState())
                    .horizontalScroll(rememberScrollState()),
            ) {
                if (state.previewLoading || text == null) {
                    CircularProgressIndicator()
                } else {
                    val highlighted = remember(path, text) { highlight(text, path.substringAfterLast('.', "")) }
                    Text(
                        highlighted,
                        color = Color(0xFFE6EDF3),
                        fontFamily = FontFamily.Monospace,
                        fontSize = 11.sp,
                        lineHeight = 15.sp,
                        softWrap = false,
                    )
                }
            }
        },
        confirmButton = { TextButton(onClick = vm::closePreview) { Text("Close") } },
    )
}

private fun statusLabel(status: String): String = when (status) {
    "awaiting_approval" -> "Needs your approval"
    "running" -> "Running"
    "planning" -> "Planning"
    "succeeded" -> "Succeeded"
    "failed" -> "Failed"
    "cancelled" -> "Stopped"
    else -> status
}

@Composable
private fun statusColor(status: String): Color = when (status) {
    "succeeded" -> Green
    "failed" -> Red
    "awaiting_approval" -> Amber
    "cancelled" -> MaterialTheme.colorScheme.onSurfaceVariant
    else -> MaterialTheme.colorScheme.primary
}
