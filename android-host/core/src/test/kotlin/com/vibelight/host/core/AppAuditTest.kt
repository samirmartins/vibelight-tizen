package com.vibelight.host.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Things about the APK's sources that can be checked without building it: translations, manifest, privacy. */
class AppAuditTest {
    private val repo = File(System.getProperty("vibelight.repoRoot"))
    private val app = File(repo, "android-host/app")

    private fun strings(folder: String): Map<String, String> =
        Regex("""<string name="([^"]+)">(.*?)</string>""", RegexOption.DOT_MATCHES_ALL).findAll(File(app, "src/main/res/$folder/strings.xml").readText()).associate { it.groupValues[1] to it.groupValues[2] }

    private fun placeholders(text: String) = Regex("%\\d\\$[sd]").findAll(text).map { it.value }.sorted().toList()

    @Test fun everyStringExistsInAllThreeLanguagesWithTheSamePlaceholders() {
        val english = strings("values")
        for (folder in listOf("values-pt-rBR", "values-es")) {
            val other = strings(folder)
            assertEquals("$folder has the same keys", english.keys, other.keys)
            for ((key, text) in english) assertEquals("$folder $key placeholders", placeholders(text), placeholders(other[key]!!))
            for ((key, text) in other) assertTrue("$folder $key is not empty", text.isNotBlank())
        }
    }

    @Test fun everyStringTheCodeUsesIsDefined() {
        val defined = strings("values").keys
        val used = app.resolve("src/main/java").walkTopDown().filter { it.extension == "kt" }.flatMap { Regex("R\\.string\\.(\\w+)").findAll(it.readText()).map { m -> m.groupValues[1] } }.toSet()
        assertTrue(used.isNotEmpty())
        assertEquals("used but not defined", emptySet<String>(), used - defined)
        assertEquals("defined but never used (dead translations)", emptySet<String>(), defined - used - setOf("app_name"))
    }

    @Test fun theManifestAsksForNoMoreThanItNeeds() {
        val manifest = File(app, "src/main/AndroidManifest.xml").readText()
        val permissions = Regex("""uses-permission android:name="android\.permission\.(\w+)"""").findAll(manifest).map { it.groupValues[1] }.toSet()
        assertEquals(setOf("INTERNET", "ACCESS_NETWORK_STATE", "ACCESS_WIFI_STATE", "WAKE_LOCK", "FOREGROUND_SERVICE", "FOREGROUND_SERVICE_MEDIA_PROJECTION", "FOREGROUND_SERVICE_MICROPHONE", "RECORD_AUDIO", "POST_NOTIFICATIONS"), permissions)
        assertTrue("the service is a media-projection one", Regex("""foregroundServiceType="[^"]*mediaProjection""").containsMatchIn(manifest))
        assertTrue("package visibility for the Apps list", manifest.contains("<queries>") && manifest.contains("android.intent.category.LAUNCHER"))
        assertTrue(manifest.contains("""android:allowBackup="false"""")); assertFalse(manifest.contains("debuggable"))
        assertFalse("nothing but the launcher activity is exported", Regex("""android:exported="true"""").findAll(manifest).count() > 1)
    }

    @Test fun targetsAndroid10UpAndPullsNoTrackers() {
        val gradle = File(app, "build.gradle.kts").readText()
        assertTrue(gradle.contains("minSdk = 29")); assertTrue(gradle.contains("targetSdk = 34"))
        val all = (gradle + File(repo, "android-host/core/build.gradle.kts").readText()).lowercase()
        for (tracker in listOf("firebase", "crashlytics", "analytics", "admob", "appsflyer", "sentry", "mixpanel", "play-services-ads")) assertFalse("tracker $tracker", all.contains(tracker))
    }

    @Test fun theLibwebrtcVersionHasTheAudioBufferCallbackTheSoundDependsOn() {
        val gradle = File(app, "build.gradle.kts").readText()
        val version = Regex("""webrtc-sdk:android:(\d+)""").find(gradle)!!.groupValues[1].toInt()
        assertTrue("AudioBufferCallback exists from 144 on (checked in the artifact); older builds cannot carry the phone's sound", version >= 144)
    }
}
