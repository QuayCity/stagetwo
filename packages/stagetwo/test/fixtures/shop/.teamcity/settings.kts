import jetbrains.buildServer.configs.kotlin.*
import jetbrains.buildServer.configs.kotlin.buildSteps.script

version = "2025.11"

project {
    buildType(Build)
    buildType(DeployDatabase)
}

object Build : BuildType({
    name = "Build and test"
    steps {
        script { scriptContent = "dotnet build && dotnet test" }
    }
})

object DeployDatabase : BuildType({
    name = "Deploy database"
    steps {
        script { scriptContent = "SqlPackage /Action:Publish /SourceFile:Shop.dacpac" }
    }
})

// object Old : BuildType({ name = "Old" })
