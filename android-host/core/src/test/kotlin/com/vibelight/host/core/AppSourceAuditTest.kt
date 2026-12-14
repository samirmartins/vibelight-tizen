package com.vibelight.host.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * What can be said about the app's Kotlin without the Android SDK: delimiters balance, what it imports from the core exists,
 * and the resources it names are there. Not a compiler, but it catches the slips that would cost a long build to find.
 */
class AppSourceAuditTest {
    private val repo = File(System.getProperty("vibelight.repoRoot"))
    private val appSources = File(repo, "android-host/app/src/main/java").walkTopDown().filter { it.extension == "kt" }.toList()
    private val coreSources = File(repo, "android-host/core/src/main/kotlin").walkTopDown().filter { it.extension == "kt" }.joinToString("\n") { it.readText() }

    /** Delimiters left over after skipping comments, string literals and character literals. */
    private fun unbalanced(text: String): String? {
        val stack = ArrayDeque<Char>(); var i = 0; var commentDepth = 0
        val pairs = mapOf(')' to '(', ']' to '[', '}' to '{')
        while (i < text.length) {
            val c = text[i]
            when {
                commentDepth > 0 -> when {
                    text.startsWith("/*", i) -> { commentDepth++; i++ }
                    text.startsWith("*/", i) -> { commentDepth--; i++ }
                }
                text.startsWith("//", i) -> { while (i < text.length && text[i] != '\n') i++ }
                text.startsWith("/*", i) -> { commentDepth = 1; i++ }
                text.startsWith("\"\"\"", i) -> { i = text.indexOf("\"\"\"", i + 3).let { if (it < 0) return "unterminated raw string" else it + 2 } }
                c == '"' -> { i++; while (i < text.length && text[i] != '"') { if (text[i] == '\\') i++; if (i < text.length && text[i] == '\n') return "newline in a string"; i++ } }
                c == '\'' -> { i++; while (i < text.length && text[i] != '\'') { if (text[i] == '\\') i++; i++ } }
                c in "([{" -> stack.addLast(c)
                c in ")]}" -> if (stack.isEmpty() || stack.removeLast() != pairs[c]) return "unexpected '$c' near offset $i"
            }
            i++
        }
        return if (stack.isNotEmpty()) "unclosed '${stack.last()}'" else if (commentDepth > 0) "unterminated comment" else null
    }

    @Test fun theAddressIsShownWithoutThePort() {
        // The TV assumes port 8000, so the owner types only the address.
        for (file in appSources) assertTrue(file.name, !file.readText().contains(":\${HostRuntime.PORT}"))
    }

    @Test fun theCaptureAsksForTheWholeScreen() {
        // From Android 14 the system offers "a single app", which leaves this app in the background when the host must start.
        assertTrue(appSources.any { it.readText().contains("createConfigForDefaultDisplay()") })
    }

    @Test fun everyFileHasBalancedDelimiters() {
        assertTrue(appSources.size >= 8)
        for (file in appSources) assertEquals(file.name, null, unbalanced(file.readText()))
    }

    @Test fun everythingImportedFromTheCoreExists() {
        for (file in appSources) for (match in Regex("import com\\.vibelight\\.host\\.core\\.((?:\\w+\\.)*)(\\w+)").findAll(file.readText())) {
            val name = match.groupValues[2]
            val declared = Regex("""(class|object|interface|enum class|typealias)\s+$name\b|fun\s+$name\b""").containsMatchIn(coreSources)
            assertTrue("${file.name} imports $name, which the core does not declare", declared)
        }
    }

    @Test fun everyDrawableAndMipmapNamedExists() {
        val resources = File(repo, "android-host/app/src/main/res")
        for (file in appSources) for (match in Regex("R\\.(mipmap|drawable)\\.(\\w+)").findAll(file.readText())) {
            val found = resources.walkTopDown().any { it.isFile && it.nameWithoutExtension == match.groupValues[2] && it.parentFile.name.startsWith(match.groupValues[1]) }
            assertTrue("${file.name}: R.${match.groupValues[1]}.${match.groupValues[2]}", found)
        }
    }

    @Test fun theCoreInterfacesTheAppImplementsAreImplementedWholly() {
        // CaptureSource and MediaEngine are the two seams the app fills in; a missing member only shows at compile time.
        val capture = File(repo, "android-host/app/src/main/java/com/vibelight/host/service/HostRuntime.kt").readText()
        assertTrue(capture.contains("override fun projectionData()") && capture.contains("override fun captureStopped()"))
        val engine = File(repo, "android-host/app/src/main/java/com/vibelight/host/media/AndroidMediaEngine.kt").readText()
        for (member in listOf("start(", "applyAnswer(", "addCandidate(", "stop(", "screenChanged(")) assertTrue("AndroidMediaEngine.$member", engine.contains("override fun $member"))
    }

    @Test fun theAuditCatchesWhatItIsMeantTo() {
        assertEquals(null, unbalanced("fun f() { val s = \"}\" ; /* ( */ // [ \n }"))
        assertTrue(unbalanced("fun f() { (1 + 2 }") != null); assertTrue(unbalanced("fun f() {") != null); assertTrue(unbalanced("}") != null)
    }
}
