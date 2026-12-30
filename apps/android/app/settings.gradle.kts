pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "VisomiStack"
include(":app-e2e")
project(":app-e2e").projectDir = file("../app-e2e")
