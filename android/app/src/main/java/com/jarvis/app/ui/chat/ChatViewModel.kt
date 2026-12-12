package com.jarvis.app.ui.chat

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.jarvis.app.data.ChatEvent
import com.jarvis.app.data.ConversationSummary
import com.jarvis.app.data.Graph
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class UiMessage(
    val id: Long,
    val fromUser: Boolean,
    val text: String,
    val streaming: Boolean = false,
)

data class ChatUiState(
    val conversationId: String? = null,
    val title: String = "New chat",
    val messages: List<UiMessage> = emptyList(),
    val sending: Boolean = false,
    val loadingMessages: Boolean = false,
    val error: String? = null,
    val notice: String? = null,
    val modelLabel: String? = null,
    val conversations: List<ConversationSummary> = emptyList(),
    val query: String = "",
    val listLoading: Boolean = false,
)

class ChatViewModel : ViewModel() {
    private val _state = MutableStateFlow(ChatUiState())
    val state: StateFlow<ChatUiState> = _state.asStateFlow()

    private var nextId = 0L
    private var sendJob: Job? = null
    private var searchJob: Job? = null
    private var boundUser: String? = null

    private val api get() = Graph.chatApi
    private val repo get() = Graph.conversations

    /** Clears all chat state when a different account signs in on this device. */
    fun bindUser(user: String?) {
        if (user == boundUser) return
        boundUser = user
        sendJob?.cancel()
        searchJob?.cancel()
        _state.value = ChatUiState()
    }

    fun send(text: String) {
        val trimmed = text.trim()
        if (trimmed.isEmpty() || _state.value.sending) return

        val userMessage = UiMessage(nextId++, fromUser = true, text = trimmed)
        val botMessage = UiMessage(nextId++, fromUser = false, text = "", streaming = true)
        val botId = botMessage.id
        val existingId = _state.value.conversationId

        _state.update {
            it.copy(
                messages = it.messages + userMessage + botMessage,
                sending = true,
                error = null,
                notice = null,
                title = if (existingId == null) trimmed.replace(Regex("\\s+"), " ").take(60) else it.title,
            )
        }

        sendJob = viewModelScope.launch {
            val reply = StringBuilder()
            try {
                api.stream(trimmed, existingId).collect { event ->
                    when (event) {
                        is ChatEvent.Meta ->
                            _state.update { it.copy(conversationId = event.conversationId.ifBlank { null }) }
                        is ChatEvent.Start ->
                            _state.update { it.copy(modelLabel = event.model) }
                        is ChatEvent.Fallback ->
                            _state.update { it.copy(notice = "${event.from} was unavailable, so JARVIS switched to ${event.to}.") }
                        is ChatEvent.Delta -> {
                            reply.append(event.text)
                            updateBot(botId, reply.toString())
                        }
                        is ChatEvent.Error ->
                            _state.update { it.copy(error = event.message) }
                        ChatEvent.Done -> Unit
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(error = e.message ?: "Something went wrong.") }
            } finally {
                finishBot(botId, reply.isEmpty())
                refreshList()
            }
        }
    }

    /** Stops generation. Whatever has streamed so far is kept. */
    fun stop() {
        sendJob?.cancel()
    }

    fun newChat() {
        sendJob?.cancel()
        _state.update {
            it.copy(
                conversationId = null,
                title = "New chat",
                messages = emptyList(),
                sending = false,
                loadingMessages = false,
                error = null,
                notice = null,
                modelLabel = null,
            )
        }
    }

    fun open(conversation: ConversationSummary) {
        sendJob?.cancel()
        _state.update {
            it.copy(
                conversationId = conversation.id,
                title = conversation.title,
                messages = emptyList(),
                sending = false,
                loadingMessages = true,
                error = null,
                notice = null,
                modelLabel = null,
            )
        }
        viewModelScope.launch {
            try {
                val stored = repo.messages(conversation.id)
                _state.update { s ->
                    if (s.conversationId != conversation.id) {
                        s
                    } else {
                        s.copy(
                            loadingMessages = false,
                            messages = stored.map { UiMessage(nextId++, it.role == "user", it.content) },
                        )
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(loadingMessages = false, error = e.message ?: "Could not load conversation.") }
            }
        }
    }

    fun refreshList() {
        viewModelScope.launch {
            _state.update { it.copy(listLoading = true) }
            try {
                val list = repo.list(_state.value.query)
                _state.update { it.copy(conversations = list, listLoading = false) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(listLoading = false, error = e.message ?: "Could not load conversations.") }
            }
        }
    }

    fun setQuery(query: String) {
        _state.update { it.copy(query = query) }
        searchJob?.cancel()
        searchJob = viewModelScope.launch {
            delay(300)
            refreshList()
        }
    }

    fun rename(id: String, title: String) {
        viewModelScope.launch {
            try {
                repo.rename(id, title)
                val clean = title.trim().take(120)
                _state.update { s ->
                    s.copy(
                        title = if (s.conversationId == id) clean else s.title,
                        conversations = s.conversations.map { if (it.id == id) it.copy(title = clean) else it },
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(error = e.message ?: "Could not rename conversation.") }
            }
        }
    }

    fun delete(id: String) {
        viewModelScope.launch {
            try {
                repo.delete(id)
                if (_state.value.conversationId == id) newChat()
                _state.update { s -> s.copy(conversations = s.conversations.filterNot { it.id == id }) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(error = e.message ?: "Could not delete conversation.") }
            }
        }
    }

    fun dismissError() {
        _state.update { it.copy(error = null) }
    }

    private fun updateBot(id: Long, text: String) {
        _state.update { s -> s.copy(messages = s.messages.map { if (it.id == id) it.copy(text = text) else it }) }
    }

    private fun finishBot(id: Long, empty: Boolean) {
        _state.update { s ->
            s.copy(
                sending = false,
                messages = if (empty) {
                    s.messages.filterNot { it.id == id }
                } else {
                    s.messages.map { if (it.id == id) it.copy(streaming = false) else it }
                },
            )
        }
    }
}
