import org.gradle.api.tasks.testing.logging.TestExceptionFormat

plugins {
    kotlin("jvm") version "1.9.25"
    `java-library`
}

group = "com.vibelight.host"
version = "5.0.2"

kotlin { jvmToolchain(17) }

dependencies {
    // Android ships org.json; the same API is a plain dependency for the JVM tests.
    compileOnly("org.json:json:20240303")
    testImplementation("org.json:json:20240303")
    testImplementation("junit:junit:4.13.2")
}

tasks.test {
    useJUnit()
    // The interoperability tests run the TV's real client code with Node, in this repository's checkout.
    systemProperty("vibelight.repoRoot", rootDir.resolve("../..").canonicalPath)
    testLogging { exceptionFormat = TestExceptionFormat.FULL; showStandardStreams = false }
}

// The classpath of the test classes, for harness.sh: the TV's tests start the phone-side host without Gradle in the way.
tasks.register("writeHarnessClasspath") {
    dependsOn("testClasses")
    doLast {
        val files = sourceSets["test"].runtimeClasspath.files.filter { it.exists() }
        layout.buildDirectory.file("harness.classpath").get().asFile.writeText(files.joinToString(":") { it.absolutePath })
    }
}
