import jetbrains.buildServer.configs.kotlin.*
import jetbrains.buildServer.configs.kotlin.buildFeatures.pullRequests
import jetbrains.buildServer.configs.kotlin.buildSteps.dotnetBuild
import jetbrains.buildServer.configs.kotlin.buildSteps.dotnetTest
import jetbrains.buildServer.configs.kotlin.buildSteps.powerShell
import jetbrains.buildServer.configs.kotlin.buildSteps.script
import jetbrains.buildServer.configs.kotlin.triggers.schedule
import jetbrains.buildServer.configs.kotlin.triggers.vcs

/*
 * The shop's TeamCity project: build and test on every push, deploy by hand,
 * and a nightly database refresh.
 */

version = "2025.11"

project {
    buildType(Build)
    buildType(Deploy)
    buildType(Nightly)

    params {
        param("env.APP", "shop")
    }
}

object Build : BuildType({
    name = "Build and test"

    artifactRules = """
        Shop/bin/Release/** => shop.zip
        reports/*.xml
    """.trimIndent()

    vcs {
        root(DslContext.settingsRoot)
    }

    steps {
        dotnetBuild {
            name = "Build"
            projects = "Shop.sln"
            configuration = "Release"
        }
        dotnetTest {
            name = "Test"
            projects = "Shop.Tests/Shop.Tests.csproj"
        }
        script {
            name = "Version"
            scriptContent = """
                echo "Building %env.APP% %build.number% on %teamcity.build.branch%"
                echo "${'$'}HOME is home"
            """.trimIndent()
        }
        script {
            name = "Clean up"
            executionMode = BuildStep.ExecutionMode.ALWAYS
            scriptContent = "rm -rf tmp"
        }
    }

    triggers {
        vcs {
            branchFilter = """
                +:<default>
                +:release/*
            """.trimIndent()
        }
    }

    features {
        pullRequests {
            provider = github {
                authType = token {
                    token = "credentialsJSON:00000000-0000-0000-0000-000000000000"
                }
            }
        }
    }

    requirements {
        equals("teamcity.agent.jvm.os.name", "Linux")
    }
})

object Deploy : BuildType({
    name = "Deploy"

    params {
        select("deploy.target", "test", label = "Where to deploy", display = ParameterDisplay.PROMPT,
            options = listOf("test", "production"))
        password("env.DB_PASSWORD", "credentialsJSON:11111111-1111-1111-1111-111111111111", display = ParameterDisplay.HIDDEN)
    }

    steps {
        powerShell {
            name = "Deploy database"
            scriptMode = script {
                content = """
                    SqlPackage /Action:Publish /SourceFile:Shop.dacpac /TargetServerName:%deploy.target%-db /TargetPassword:${'$'}env:DB_PASSWORD
                """.trimIndent()
            }
        }
        script {
            name = "Notify"
            scriptContent = "curl -X POST %teamcity.serverUrl%/notify"
        }
    }

    dependencies {
        snapshot(Build) {
        }
        artifacts(Build) {
            artifactRules = "shop.zip!** => Shop"
        }
    }

    requirements {
        contains("teamcity.agent.jvm.os.name", "Windows")
    }
})

object Nightly : BuildType({
    name = "Nightly refresh"

    steps {
        script {
            name = "Refresh test data"
            scriptContent = "flyway -url=%env.TEST_DB_URL% clean migrate"
            dockerImage = "flyway/flyway:11"
        }
    }

    triggers {
        schedule {
            schedulingPolicy = daily {
                hour = 2
                minute = 30
            }
            branchFilter = "+:<default>"
            triggerBuild = always()
        }
    }
})
