package com.jarvis.app.ui.nav

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Chat
import androidx.compose.material.icons.filled.CloudUpload
import androidx.compose.material.icons.filled.Code
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Memory
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.Psychology
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.SmartToy
import androidx.compose.material.icons.filled.Storage
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconToggleButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.NavigationDrawerItem
import androidx.compose.material3.NavigationDrawerItemDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import com.jarvis.app.BuildConfig
import com.jarvis.app.ui.agent.AgentScreen
import com.jarvis.app.ui.agent.AgentViewModel
import com.jarvis.app.ui.chat.ChatScreen
import com.jarvis.app.ui.chat.ChatViewModel
import com.jarvis.app.ui.chat.HistorySheet
import com.jarvis.app.ui.github.GithubScreen
import com.jarvis.app.ui.memory.MemoryScreen
import com.jarvis.app.ui.models.ModelsScreen
import com.jarvis.app.ui.projects.ProjectsScreen
import kotlinx.coroutines.launch

enum class Destination(
    val route: String,
    val label: String,
    val icon: ImageVector,
    val blurb: String,
    val stage: Int,
) {
    Chat("chat", "Chat", Icons.Filled.Chat, "", 2),
    Projects("projects", "Projects", Icons.Filled.Folder, "Projects and per-project memory.", 3),
    GitHub("github", "GitHub", Icons.Filled.Code, "Repositories, files, pull requests and Actions.", 4),
    Deployments("deployments", "Deployments", Icons.Filled.CloudUpload, "Vercel projects and deployment status.", 6),
    Supabase("supabase", "Supabase", Icons.Filled.Storage, "Schemas, SQL and storage.", 6),
    Models("models", "AI Models", Icons.Filled.Memory, "Provider status, model selection and fallback.", 2),
    Memory("memory", "Memory", Icons.Filled.Psychology, "Inspect, edit and delete stored memories.", 3),
    Settings("settings", "Settings", Icons.Filled.Settings, "", 1),
}

// Destinations with a real screen. Everything else shows a labelled placeholder for its stage.
private val IMPLEMENTED = setOf(
    Destination.Chat,
    Destination.Projects,
    Destination.GitHub,
    Destination.Models,
    Destination.Memory,
    Destination.Settings,
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun JarvisApp(email: String?, onSignOut: () -> Unit) {
    val nav = rememberNavController()
    val drawer = rememberDrawerState(DrawerValue.Closed)
    val scope = rememberCoroutineScope()
    val backStack by nav.currentBackStackEntryAsState()
    val current = Destination.entries.firstOrNull { it.route == backStack?.destination?.route } ?: Destination.Chat

    // Activity-scoped so conversations and running tasks survive navigation and rotation.
    val chatVm: ChatViewModel = viewModel()
    val agentVm: AgentViewModel = viewModel()
    val chatState by chatVm.state.collectAsState()
    var showHistory by remember { mutableStateOf(false) }
    var agentMode by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(email) {
        chatVm.bindUser(email)
        agentVm.bindUser(email)
    }

    ModalNavigationDrawer(
        drawerState = drawer,
        drawerContent = {
            ModalDrawerSheet {
                Text(
                    "JARVIS",
                    modifier = Modifier.padding(horizontal = 28.dp, vertical = 24.dp),
                    style = MaterialTheme.typography.titleLarge,
                    color = MaterialTheme.colorScheme.primary,
                )
                Destination.entries.forEach { d ->
                    NavigationDrawerItem(
                        label = { Text(d.label) },
                        icon = { Icon(d.icon, contentDescription = null) },
                        selected = d == current,
                        onClick = {
                            scope.launch { drawer.close() }
                            nav.navigate(d.route) {
                                popUpTo(nav.graph.findStartDestination().id) { saveState = true }
                                launchSingleTop = true
                                restoreState = true
                            }
                        },
                        modifier = Modifier.padding(NavigationDrawerItemDefaults.ItemPadding),
                    )
                }
            }
        },
    ) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = {
                        Text(
                            when {
                                current != Destination.Chat -> current.label
                                agentMode -> "Agent"
                                else -> chatState.title
                            },
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    },
                    navigationIcon = {
                        IconButton(onClick = { scope.launch { drawer.open() } }) {
                            Icon(Icons.Filled.Menu, contentDescription = "Menu")
                        }
                    },
                    actions = {
                        if (current == Destination.Chat) {
                            IconToggleButton(checked = agentMode, onCheckedChange = { agentMode = it }) {
                                Icon(
                                    Icons.Filled.SmartToy,
                                    contentDescription = if (agentMode) "Agent mode on" else "Agent mode off",
                                    tint = if (agentMode) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            if (!agentMode) {
                                IconButton(onClick = {
                                    chatVm.refreshList()
                                    showHistory = true
                                }) {
                                    Icon(Icons.Filled.History, contentDescription = "Conversation history")
                                }
                                IconButton(onClick = { chatVm.newChat() }) {
                                    Icon(Icons.Filled.Add, contentDescription = "New chat")
                                }
                            }
                        }
                    },
                )
            },
        ) { padding ->
            NavHost(
                navController = nav,
                startDestination = Destination.Chat.route,
                modifier = Modifier.padding(padding),
            ) {
                composable(Destination.Chat.route) {
                    if (agentMode) AgentScreen(agentVm) else ChatScreen(chatVm)
                }
                composable(Destination.Projects.route) { ProjectsScreen() }
                composable(Destination.GitHub.route) { GithubScreen() }
                composable(Destination.Models.route) { ModelsScreen() }
                composable(Destination.Memory.route) { MemoryScreen() }
                composable(Destination.Settings.route) { SettingsScreen(email, onSignOut) }
                Destination.entries
                    .filter { it !in IMPLEMENTED }
                    .forEach { d -> composable(d.route) { PlaceholderScreen(d) } }
            }
        }
    }

    if (showHistory && !agentMode) {
        HistorySheet(vm = chatVm, onDismiss = { showHistory = false })
    }
}

@Composable
private fun PlaceholderScreen(destination: Destination) {
    Column(
        Modifier.fillMaxSize().padding(32.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(destination.icon, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
        Spacer(Modifier.height(16.dp))
        Text(destination.label, style = MaterialTheme.typography.titleLarge)
        Spacer(Modifier.height(8.dp))
        Text(
            destination.blurb,
            textAlign = TextAlign.Center,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(16.dp))
        Text(
            "Not implemented yet. Planned for Stage ${destination.stage}.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun SettingsScreen(email: String?, onSignOut: () -> Unit) {
    val configured = !BuildConfig.SUPABASE_URL.contains("YOUR_PROJECT")
    val backendConfigured = !BuildConfig.BACKEND_URL.contains("YOUR_BACKEND")
    Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Account", style = MaterialTheme.typography.titleMedium)
        Text(email ?: "Signed in", color = MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.height(16.dp))
        Text("Connections", style = MaterialTheme.typography.titleMedium)
        Text(
            if (configured) "Supabase configured" else "Supabase not configured (placeholder build)",
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
            if (backendConfigured) "Backend configured" else "Backend not configured (placeholder build)",
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(24.dp))
        OutlinedButton(onClick = onSignOut) { Text("Sign out") }
    }
}
