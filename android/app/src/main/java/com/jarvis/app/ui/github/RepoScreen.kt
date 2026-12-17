package com.jarvis.app.ui.github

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
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ScrollableTabRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.jarvis.app.data.FileContent
import com.jarvis.app.ui.chat.highlight

private val TABS = listOf("Files", "Branches", "PRs", "Issues", "Actions")
private const val MAX_SHOWN_CHARS = 60_000

@Composable
fun RepoScreen(vm: GithubViewModel, state: GithubUiState) {
    val repo = state.selected ?: return
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = vm::back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back") }
            Column(Modifier.weight(1f)) {
                Text(repo.fullName, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(
                    "default branch: ${repo.defaultBranch}",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            IconButton(onClick = vm::refreshTab) { Icon(Icons.Filled.Refresh, contentDescription = "Refresh") }
        }
        ScrollableTabRow(selectedTabIndex = state.tab, edgePadding = 8.dp) {
            TABS.forEachIndexed { index, label ->
                Tab(selected = state.tab == index, onClick = { vm.selectTab(index) }, text = { Text(label) })
            }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            when (state.tab) {
                0 -> FilesTab(vm, state)
                1 -> TabList(state.branches, state.tabLoading, "No branches.") { b ->
                    InfoCard(b.name, if (b.isProtected) "protected" else null, null)
                }
                2 -> TabList(state.prs, state.tabLoading, "No pull requests.") { pr ->
                    InfoCard(
                        title = "#${pr.number} ${pr.title}",
                        subtitle = "${pr.head} \u2192 ${pr.base} \u2022 ${pr.author}" + if (pr.draft) " \u2022 draft" else "",
                        trailing = pr.state,
                    )
                }
                3 -> TabList(state.issues, state.tabLoading, "No issues.") { issue ->
                    InfoCard(
                        title = "#${issue.number} ${issue.title}",
                        subtitle = (listOf(issue.author) + issue.labels).joinToString(" \u2022 "),
                        trailing = issue.state,
                    )
                }
                else -> TabList(state.runs, state.tabLoading, "No workflow runs yet.") { run ->
                    InfoCard(
                        title = "${run.name} #${run.runNumber}",
                        subtitle = "${run.branch} \u2022 ${run.event}",
                        trailing = run.conclusion ?: run.status.replace('_', ' '),
                        trailingColor = statusColor(run.conclusion),
                        onClick = { vm.openRun(run) },
                    )
                }
            }
        }
    }

    if (state.runDetailLoading || state.runDetail != null) {
        AlertDialog(
            onDismissRequest = vm::closeRun,
            title = { Text(state.runDetail?.name ?: "Loading\u2026") },
            text = { RunDetailBody(vm, state) },
            confirmButton = { TextButton(onClick = vm::closeRun) { Text("Close") } },
        )
    }
}

@Composable
private fun FilesTab(vm: GithubViewModel, state: GithubUiState) {
    val file = state.file
    when {
        file != null -> FileViewer(file, onClose = vm::back)
        state.entries == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            if (state.contentLoading) CircularProgressIndicator() else Text("Pull refresh to load files.")
        }
        else -> LazyColumn(contentPadding = PaddingValues(vertical = 8.dp)) {
            item {
                if (state.contentLoading) LinearProgressIndicator(Modifier.fillMaxWidth())
                Text(
                    "/" + state.path,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                    style = MaterialTheme.typography.labelMedium,
                    fontFamily = FontFamily.Monospace,
                    color = MaterialTheme.colorScheme.primary,
                )
            }
            if (state.path.isNotEmpty()) {
                item { EntryRow("..", isDir = true, size = 0) { vm.open(state.path.substringBeforeLast('/', "")) } }
            }
            items(state.entries, key = { it.path }) { e -> EntryRow(e.name, e.isDir, e.size) { vm.open(e.path) } }
            if (state.entries.isEmpty()) {
                item {
                    Text(
                        "This folder is empty.",
                        modifier = Modifier.padding(16.dp),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

@Composable
private fun EntryRow(name: String, isDir: Boolean, size: Long, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            if (isDir) Icons.Filled.Folder else Icons.Filled.Description,
            contentDescription = null,
            modifier = Modifier.size(20.dp),
            tint = if (isDir) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.width(12.dp))
        Text(name, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (!isDir) {
            Text(formatBytes(size), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun FileViewer(file: FileContent, onClose: () -> Unit) {
    val clipboard = LocalClipboardManager.current
    val text = file.text
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(
                file.path,
                modifier = Modifier.weight(1f),
                style = MaterialTheme.typography.labelMedium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (text != null) TextButton(onClick = { clipboard.setText(AnnotatedString(text)) }) { Text("Copy") }
            TextButton(onClick = onClose) { Text("Close") }
        }
        when {
            text != null -> {
                val shown = text.take(MAX_SHOWN_CHARS)
                val highlighted = remember(file.path, shown) { highlight(shown, file.path.substringAfterLast('.', "")) }
                Box(
                    Modifier.fillMaxSize()
                        .verticalScroll(rememberScrollState())
                        .horizontalScroll(rememberScrollState())
                        .padding(12.dp),
                ) {
                    Text(
                        text = highlighted,
                        color = Color(0xFFE6EDF3),
                        fontFamily = FontFamily.Monospace,
                        fontSize = 12.sp,
                        lineHeight = 17.sp,
                        softWrap = false,
                    )
                }
            }
            file.binary -> Notice("This is a binary file and can't be shown.")
            file.tooLarge -> Notice("This file is too large to preview (${formatBytes(file.size)}).")
            else -> Notice("This file is empty.")
        }
    }
}

@Composable
private fun Notice(message: String) {
    Text(message, modifier = Modifier.padding(16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
private fun <T> TabList(data: List<T>?, loading: Boolean, empty: String, row: @Composable (T) -> Unit) {
    when {
        data == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            if (loading) CircularProgressIndicator() else Text("Tap refresh to load.", color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        data.isEmpty() -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Text(empty, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        else -> LazyColumn(
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            items(data) { row(it) }
        }
    }
}

@Composable
private fun InfoCard(
    title: String,
    subtitle: String?,
    trailing: String?,
    trailingColor: Color = Color.Unspecified,
    onClick: (() -> Unit)? = null,
) {
    Surface(
        color = MaterialTheme.colorScheme.surfaceVariant,
        shape = RoundedCornerShape(10.dp),
        modifier = Modifier.fillMaxWidth().let { if (onClick != null) it.clickable(onClick = onClick) else it },
    ) {
        Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(title, style = MaterialTheme.typography.bodyMedium)
                if (!subtitle.isNullOrBlank()) {
                    Text(subtitle, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            if (trailing != null) {
                Spacer(Modifier.width(8.dp))
                Text(
                    trailing,
                    style = MaterialTheme.typography.labelMedium,
                    color = if (trailingColor == Color.Unspecified) MaterialTheme.colorScheme.onSurfaceVariant else trailingColor,
                )
            }
        }
    }
}

@Composable
private fun RunDetailBody(vm: GithubViewModel, state: GithubUiState) {
    val detail = state.runDetail
    Column(Modifier.heightIn(max = 420.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (detail == null) {
            CircularProgressIndicator()
            return@Column
        }
        Text(
            detail.conclusion ?: detail.status.replace('_', ' '),
            style = MaterialTheme.typography.labelLarge,
            color = statusColor(detail.conclusion),
        )
        detail.jobs.forEach { job ->
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(job.name, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                    Text(
                        job.conclusion ?: job.status.replace('_', ' '),
                        style = MaterialTheme.typography.labelMedium,
                        color = statusColor(job.conclusion),
                    )
                }
                if (job.failedSteps.isNotEmpty()) {
                    Text(
                        "Failed: " + job.failedSteps.joinToString(", "),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error,
                    )
                }
                if (job.conclusion == "failure") {
                    TextButton(onClick = { vm.loadJobLog(job.id) }) { Text("Show error log") }
                }
                val log = state.jobLog
                if (log != null && log.first == job.id) {
                    val body = log.second.errorLines.joinToString("\n").ifBlank { log.second.tail.takeLast(800) }
                    Surface(color = Color(0xFF0D1117), shape = RoundedCornerShape(8.dp)) {
                        Text(
                            body.ifBlank { "No log output." },
                            modifier = Modifier.padding(8.dp).horizontalScroll(rememberScrollState()),
                            fontFamily = FontFamily.Monospace,
                            fontSize = 11.sp,
                            lineHeight = 15.sp,
                            softWrap = false,
                            color = Color(0xFFE6EDF3),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun statusColor(conclusion: String?): Color = when (conclusion) {
    "success" -> Color(0xFF3FB950)
    "failure", "timed_out", "startup_failure" -> Color(0xFFF85149)
    null -> Color(0xFFD29922)
    else -> MaterialTheme.colorScheme.onSurfaceVariant
}

private fun formatBytes(size: Long): String = when {
    size < 1024 -> "$size B"
    size < 1024 * 1024 -> "${size / 1024} KB"
    else -> String.format("%.1f MB", size / (1024.0 * 1024.0))
}
