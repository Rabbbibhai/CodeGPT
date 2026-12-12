package com.jarvis.app.ui.auth

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.jarvis.app.data.AuthRepository
import com.jarvis.app.data.Graph
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class AuthUiState(
    val loading: Boolean = false,
    val error: String? = null,
    val info: String? = null,
    val signedIn: Boolean = false,
)

class AuthViewModel(app: Application) : AndroidViewModel(app) {
    private val repo: AuthRepository = run {
        Graph.init(app)
        Graph.auth
    }

    private val _state = MutableStateFlow(AuthUiState(signedIn = repo.signedIn.value))
    val state: StateFlow<AuthUiState> = _state.asStateFlow()

    val email: String? get() = repo.email()

    init {
        // The repository flips this when a session is created, expires, or is signed out.
        viewModelScope.launch {
            repo.signedIn.collect { signedIn -> _state.update { it.copy(signedIn = signedIn) } }
        }
    }

    fun submit(email: String, password: String, createAccount: Boolean) {
        if (_state.value.loading) return
        viewModelScope.launch {
            _state.update { it.copy(loading = true, error = null, info = null) }
            val result = if (createAccount) {
                repo.signUp(email.trim(), password)
            } else {
                repo.signIn(email.trim(), password).map { true }
            }
            result
                .onSuccess { signedIn ->
                    _state.update {
                        it.copy(
                            loading = false,
                            info = if (signedIn) null else "Account created. Confirm your email, then sign in.",
                        )
                    }
                }
                .onFailure { e ->
                    _state.update { it.copy(loading = false, error = e.message ?: "Something went wrong") }
                }
        }
    }

    fun signOut() {
        repo.signOut()
    }
}
