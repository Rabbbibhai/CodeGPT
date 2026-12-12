package com.jarvis.app.ui.chat

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

sealed interface MdBlock {
    data class Text(val lines: List<String>) : MdBlock
    data class Code(val lang: String, val code: String) : MdBlock
}

/** Splits Markdown into prose and fenced code blocks. An unclosed fence (mid-stream) renders as code. */
fun parseBlocks(src: String): List<MdBlock> {
    val blocks = mutableListOf<MdBlock>()
    val text = mutableListOf<String>()
    val code = StringBuilder()
    var inCode = false
    var lang = ""

    fun flushText() {
        if (text.isNotEmpty()) {
            blocks.add(MdBlock.Text(text.toList()))
            text.clear()
        }
    }

    for (line in src.lines()) {
        val trimmed = line.trimStart()
        if (trimmed.startsWith("```")) {
            if (inCode) {
                blocks.add(MdBlock.Code(lang, code.toString().trimEnd('\n')))
                code.clear()
                inCode = false
            } else {
                flushText()
                inCode = true
                lang = trimmed.removePrefix("```").trim()
            }
        } else if (inCode) {
            code.append(line).append('\n')
        } else {
            text.add(line)
        }
    }
    if (inCode) blocks.add(MdBlock.Code(lang, code.toString().trimEnd('\n')))
    flushText()
    return blocks
}

private val INLINE = Regex("""\*\*(.+?)\*\*|`([^`]+)`""")
private val HEADING = Regex("""^(#{1,6})\s+(.*)$""")
private val BULLET = Regex("""^\s*[-*+]\s+(.*)$""")
private val NUMBERED = Regex("""^\s*(\d+)[.)]\s+(.*)$""")

private fun AnnotatedString.Builder.appendInline(s: String, codeBg: Color, codeColor: Color) {
    var last = 0
    for (m in INLINE.findAll(s)) {
        append(s.substring(last, m.range.first))
        val bold = m.groups[1]?.value
        val code = m.groups[2]?.value
        if (bold != null) {
            withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(bold) }
        } else if (code != null) {
            withStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = codeBg, color = codeColor)) { append(code) }
        }
        last = m.range.last + 1
    }
    append(s.substring(last))
}

private fun buildText(lines: List<String>, codeBg: Color, codeColor: Color): AnnotatedString =
    buildAnnotatedString {
        lines.forEachIndexed { i, line ->
            if (i > 0) append("\n")
            val heading = HEADING.matchEntire(line)
            val bullet = BULLET.matchEntire(line)
            val numbered = NUMBERED.matchEntire(line)
            when {
                heading != null -> {
                    val size = if (heading.groupValues[1].length <= 2) 18.sp else 16.sp
                    withStyle(SpanStyle(fontWeight = FontWeight.Bold, fontSize = size)) {
                        appendInline(heading.groupValues[2], codeBg, codeColor)
                    }
                }
                bullet != null -> {
                    append("  \u2022  ")
                    appendInline(bullet.groupValues[1], codeBg, codeColor)
                }
                numbered != null -> {
                    append("  ${numbered.groupValues[1]}. ")
                    appendInline(numbered.groupValues[2], codeBg, codeColor)
                }
                else -> appendInline(line, codeBg, codeColor)
            }
        }
    }

@Composable
fun MarkdownText(text: String, modifier: Modifier = Modifier) {
    val blocks = remember(text) { parseBlocks(text) }
    val codeBg = MaterialTheme.colorScheme.surface
    val codeColor = MaterialTheme.colorScheme.primary
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        blocks.forEach { block ->
            when (block) {
                is MdBlock.Text -> Text(
                    text = buildText(block.lines, codeBg, codeColor),
                    style = MaterialTheme.typography.bodyMedium,
                )
                is MdBlock.Code -> CodeBlock(block.lang, block.code)
            }
        }
    }
}

@Composable
private fun CodeBlock(lang: String, code: String) {
    val clipboard = LocalClipboardManager.current
    val highlighted = remember(code, lang) { highlight(code, lang) }
    Surface(
        color = Color(0xFF0D1117),
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column {
            Row(
                Modifier.fillMaxWidth().padding(start = 12.dp, end = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    lang.ifBlank { "code" },
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                TextButton(onClick = { clipboard.setText(AnnotatedString(code)) }) {
                    Icon(Icons.Filled.ContentCopy, contentDescription = null, modifier = Modifier.size(14.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("Copy", style = MaterialTheme.typography.labelMedium)
                }
            }
            Box(Modifier.horizontalScroll(rememberScrollState()).padding(start = 12.dp, end = 12.dp, bottom = 12.dp)) {
                Text(
                    text = highlighted,
                    color = Color(0xFFE6EDF3),
                    fontFamily = FontFamily.Monospace,
                    fontSize = 13.sp,
                    lineHeight = 18.sp,
                    softWrap = false,
                )
            }
        }
    }
}

// ---- lightweight syntax highlighting (keywords, strings, numbers, comments) ----

private val KEYWORDS = setOf(
    "fun", "val", "var", "class", "object", "interface", "if", "else", "when", "for", "while", "return",
    "import", "package", "private", "public", "protected", "internal", "override", "const", "let",
    "function", "export", "default", "async", "await", "def", "from", "as", "in", "is", "not", "and", "or",
    "try", "catch", "finally", "throw", "new", "this", "self", "null", "None", "true", "false", "True",
    "False", "undefined", "static", "final", "void", "int", "string", "type", "struct", "enum", "impl",
    "fn", "pub", "use", "mod", "match", "switch", "case", "break", "continue", "yield", "lambda", "with",
    "extends", "implements", "suspend", "data", "sealed", "abstract", "init", "typeof", "instanceof",
    "func", "SELECT", "FROM", "WHERE", "INSERT", "INTO", "CREATE", "TABLE", "UPDATE", "DELETE", "JOIN",
    "ON", "AND", "OR", "NOT", "NULL",
)

private val HASH_LANGS = setOf("python", "py", "bash", "sh", "shell", "yaml", "yml", "toml", "ruby", "rb", "dockerfile", "makefile")

private val TOKENS_SLASH = Regex(
    """(//[^\n]*|/\*[\s\S]*?\*/)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`[^`]*`)|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_][A-Za-z0-9_]*)\b""",
)
private val TOKENS_HASH = Regex(
    """(#[^\n]*)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`[^`]*`)|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_][A-Za-z0-9_]*)\b""",
)

private val COMMENT_COLOR = Color(0xFF6E7F8D)
private val STRING_COLOR = Color(0xFFE6B450)
private val NUMBER_COLOR = Color(0xFFC792EA)
private val KEYWORD_COLOR = Color(0xFF22D3EE)

fun highlight(code: String, lang: String): AnnotatedString {
    val regex = if (lang.lowercase() in HASH_LANGS) TOKENS_HASH else TOKENS_SLASH
    return buildAnnotatedString {
        var last = 0
        for (m in regex.findAll(code)) {
            append(code.substring(last, m.range.first))
            val token = m.value
            val color = when {
                m.groups[1] != null -> COMMENT_COLOR
                m.groups[2] != null -> STRING_COLOR
                m.groups[3] != null -> NUMBER_COLOR
                token in KEYWORDS -> KEYWORD_COLOR
                else -> null
            }
            if (color != null) {
                withStyle(SpanStyle(color = color)) { append(token) }
            } else {
                append(token)
            }
            last = m.range.last + 1
        }
        append(code.substring(last))
    }
}
