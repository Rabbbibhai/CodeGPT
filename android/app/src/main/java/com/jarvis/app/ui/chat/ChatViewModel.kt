package com.jarvis.app.ui.chat

import androidx.lifecycle.ViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

data class ChatMessage(val id: Long, val fromUser: Boolean, val text: String)

/** Stage 1: local-only. Stage 2 replaces the stub reply with streamed Gemini/Groq responses via the backend. */
class ChatViewModel : ViewModel() {
    private val _messages = MutableStateFlow<List<ChatMessage>>(emptyList())
    val messages: StateFlow<List<ChatMessage>> = _messages.asStateFlow()
    private var nextId = 0L

    fun send(text: String) {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) return
        _messages.update {
            it + ChatMessage(nextId++, true, trimmed) +
                ChatMessage(nextId++, false, "AI replies are not connected yet. Chat with Gemini/Groq arrives in Stage 2.")
        }
    }
}
