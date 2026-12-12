package com.jarvis.app

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.viewmodel.compose.viewModel
import com.jarvis.app.data.Graph
import com.jarvis.app.ui.auth.AuthScreen
import com.jarvis.app.ui.auth.AuthViewModel
import com.jarvis.app.ui.nav.JarvisApp
import com.jarvis.app.ui.theme.JarvisTheme

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Graph.init(applicationContext)
        setContent {
            JarvisTheme {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    val vm: AuthViewModel = viewModel()
                    val state by vm.state.collectAsState()
                    if (state.signedIn) {
                        JarvisApp(email = vm.email, onSignOut = vm::signOut)
                    } else {
                        AuthScreen(state = state, onSubmit = vm::submit)
                    }
                }
            }
        }
    }
}
