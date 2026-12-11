package com.jarvis.app.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val JarvisColors = darkColorScheme(
    primary = Color(0xFF22D3EE),
    onPrimary = Color(0xFF00252B),
    secondary = Color(0xFF3B82F6),
    onSecondary = Color(0xFFFFFFFF),
    background = Color(0xFF0B0D10),
    onBackground = Color(0xFFE6EDF3),
    surface = Color(0xFF12161B),
    onSurface = Color(0xFFE6EDF3),
    surfaceVariant = Color(0xFF1B2128),
    onSurfaceVariant = Color(0xFF9AA7B4),
    outline = Color(0xFF2A333D),
    error = Color(0xFFFF6B6B),
)

@Composable
fun JarvisTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = JarvisColors,
        typography = Typography(),
        content = content,
    )
}
