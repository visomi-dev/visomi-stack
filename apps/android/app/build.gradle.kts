import java.net.URI

plugins {
    id("com.android.application") version "8.13.2"
    id("com.android.test") version "8.13.2" apply false
    id("org.jetbrains.kotlin.android") version "2.2.21"
    id("org.jetbrains.kotlin.plugin.compose") version "2.2.21"
    id("org.jlleitschuh.gradle.ktlint") version "12.3.0"
    id("io.gitlab.arturbosch.detekt") version "1.23.8"
}

fun authOrigin(value: String, local: Boolean): String {
    val uri = requireNotNull(runCatching { URI(value) }.getOrNull()) { "Use a valid auth origin." }
    val host = uri.host
    require(
        host != null &&
            host == host.lowercase() &&
            host.isNotEmpty() &&
            (uri.scheme == "https" || (local && uri.scheme == "http" && host == "127.0.0.1")) &&
            (uri.port == -1 || uri.port in 1..65535) &&
            uri.port != (if (uri.scheme == "https") 443 else 80)
    ) { "Use an HTTPS auth origin, or http://127.0.0.1:<port> for androidDebugOrigin." }
    val port = if (uri.port == -1) "" else ":${uri.port}"
    require(value == "${uri.scheme}://$host$port") {
        "Use an auth origin without a path, query, or credentials."
    }
    return value
}

val debugOrigin =
    authOrigin(
        providers.gradleProperty("androidDebugOrigin").getOrElse("http://127.0.0.1:4206"),
        true
    )
val releaseOrigin = providers.gradleProperty("androidReleaseOrigin").orElse("")

val validateReleaseOrigin = tasks.register("validateReleaseOrigin") {
    inputs.property("androidReleaseOrigin", releaseOrigin)
    doLast {
        require(releaseOrigin.get().isNotBlank()) {
            "Set -PandroidReleaseOrigin to the HTTPS auth origin for release."
        }
    }
}
tasks.matching {
    it.name == "preReleaseBuild" || it.name == "generateReleaseBuildConfig"
}.configureEach {
    dependsOn(validateReleaseOrigin)
}

android {
    namespace = "dev.visomi.stack"
    compileSdk = 35
    buildToolsVersion = "35.0.0"

    defaultConfig {
        applicationId = "dev.visomi.stack"
        minSdk = 24
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"

        ndk {
            abiFilters += listOf("arm64-v8a", "x86_64")
        }
    }

    buildTypes {
        debug {
            buildConfigField("String", "AUTH_ORIGIN", "\"$debugOrigin\"")
        }
        release {
            val origin = releaseOrigin.get().takeIf(String::isNotBlank)?.let {
                authOrigin(it, false)
            }.orEmpty()
            buildConfigField("String", "AUTH_ORIGIN", "\"$origin\"")
        }
    }

    buildFeatures {
        buildConfig = true
        compose = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

val vaultModule = rootProject.file("../../../libs/go/vault")
val vaultOutput = layout.buildDirectory.dir("generated/vault")
val vaultAar = vaultOutput.map { it.file("vault.aar") }
val vaultSdk = androidComponents.sdkComponents.sdkDirectory
val vaultNdk = vaultSdk.map { it.dir("ndk/27.0.12077973") }

val bindVault = tasks.register<Exec>("bindVault") {
    workingDir(vaultModule)
    inputs.files(
        fileTree(vaultModule) {
            include("**/*.go", "go.mod", "go.sum", "eff-large-wordlist.txt")
        }
    )
    inputs.file(vaultNdk.map { it.file("source.properties") })
    outputs.dir(vaultOutput)

    doFirst {
        vaultOutput.get().asFile.mkdirs()
        environment("ANDROID_HOME", vaultSdk.get().asFile.absolutePath)
        environment("ANDROID_NDK_HOME", vaultNdk.get().asFile.absolutePath)
    }
    environment("GOTOOLCHAIN", "local")
    commandLine(
        "gomobile",
        "bind",
        "-target=android/arm64,android/amd64",
        "-androidapi=24",
        "-o",
        vaultAar.get().asFile.absolutePath,
        "./vaultbridge"
    )
}

kotlin {
    jvmToolchain(17)
}

ktlint {
    version.set("1.5.0")
}

dependencies {
    implementation(files(vaultAar).builtBy(bindVault))
    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.compose.foundation:foundation:1.8.3")
    implementation("androidx.credentials:credentials:1.5.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.5.0")
    testImplementation("junit:junit:4.13.2")
}
