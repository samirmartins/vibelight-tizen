pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}
rootProject.name = "VibeLightAndroidHost"
include(":app")

// The platform-free core (protocol, pairing, discovery) is its own build so its tests run without the Android SDK.
includeBuild("core")
