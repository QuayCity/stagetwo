// The testbed's jobs, made by Job DSL at every start. A mix of how teams really set up Jenkins over
// the years: Jenkinsfiles in the repository, scripts pasted into the job, freestyle jobs with
// plugins, and jobs that only exist for a Windows machine that is long gone.

def gitea = 'http://gitea:3000/stagetwo'

// 1. One pipeline: a multibranch job, the Jenkinsfile lives in the repository.
folder('apps') { description('Applications built from the Jenkinsfile in their repository') }

multibranchPipelineJob('apps/hello-api') {
  description('Restore, build, test and publish in one Jenkinsfile')
  branchSources {
    branchSource {
      source {
        git {
          id('hello-api')
          remote("${gitea}/hello-api.git")
          credentialsId('gitea')
          traits { gitBranchDiscovery() }
        }
      }
    }
  }
  orphanedItemStrategy { discardOldItems { numToKeep(5) } }
  triggers { periodicFolderTrigger { interval('1d') } }
}

// 2. Separate pipelines for build, test and deploy, chained on Jenkins, the scripts in the jobs.
folder('orders') {
  description('Orders: build, then test, then deploy')
  // The team's steps, set on the folder: its jobs load them with @Library('orders-steps').
  properties {
    folderLibraries {
      libraries {
        libraryConfiguration {
          name('orders-steps')
          defaultVersion('main')
          implicit(false)
          retriever {
            modernSCM {
              scm {
                git {
                  remote("${gitea}/pipeline-library.git")
                  credentialsId('gitea')
                }
              }
            }
          }
        }
      }
    }
  }
}

pipelineJob('orders/nightly') {
  description('The nightly build with the folder library: its steps build and test, and tell the team when it fails')
  properties {
    pipelineTriggers { triggers { cron { spec('H 3 * * *') } } }
  }
  definition {
    cps {
      sandbox()
      script('''
@Library('orders-steps') _

pipeline {
    agent { label 'dotnet' }
    stages {
        stage('Checkout') {
            steps {
                git url: 'http://gitea:3000/stagetwo/orders.git', branch: 'main', credentialsId: 'gitea'
            }
        }
        stage('Build') {
            steps {
                dotnetBuild(solution: 'orders.sln', configuration: 'Release')
            }
        }
    }
    post {
        failure {
            notifyTeam('The nightly orders build failed')
        }
    }
}
''')
    }
  }
}

pipelineJob('orders/build') {
  description('Builds and publishes the API; the test job starts when this one succeeds')
  properties {
    pipelineTriggers { triggers { pollSCM { scmpoll_spec('H/15 * * * *') } } }
  }
  definition {
    cps {
      sandbox()
      script('''
pipeline {
    agent { label 'dotnet' }
    options {
        timestamps()
        buildDiscarder(logRotator(numToKeepStr: '10'))
    }
    parameters {
        string(name: 'BRANCH', defaultValue: 'main', description: 'Branch to build')
    }
    stages {
        stage('Checkout') {
            steps {
                git url: 'http://gitea:3000/stagetwo/orders.git', branch: params.BRANCH, credentialsId: 'gitea'
            }
        }
        stage('Build') {
            steps {
                sh 'dotnet build orders.sln -c Release'
                sh 'dotnet publish src/Orders.Api/Orders.Api.csproj -c Release --no-build -o out/orders-api'
                sh 'tar czf out/orders-api.tgz -C out orders-api'
            }
        }
        stage('Archive') {
            steps {
                archiveArtifacts artifacts: 'out/orders-api.tgz', fingerprint: true
            }
        }
    }
}
''')
    }
  }
}

pipelineJob('orders/test') {
  description('Unit tests with coverage, after every successful build')
  properties {
    pipelineTriggers { triggers { upstream { upstreamProjects('orders/build'); threshold('SUCCESS') } } }
  }
  definition {
    cps {
      sandbox()
      script('''
pipeline {
    agent { label 'dotnet' }
    options { timestamps() }
    stages {
        stage('Checkout') {
            steps {
                git url: 'http://gitea:3000/stagetwo/orders.git', branch: 'main', credentialsId: 'gitea'
            }
        }
        stage('Unit tests') {
            steps {
                sh 'dotnet test orders.sln -c Release --collect:"XPlat Code Coverage" --logger "junit;LogFilePath=$WORKSPACE/TestResults/{assembly}.xml"'
            }
            post {
                always {
                    junit 'TestResults/*.xml'
                    archiveArtifacts artifacts: '**/coverage.cobertura.xml', allowEmptyArchive: true
                }
            }
        }
    }
}
''')
    }
  }
}

pipelineJob('orders/deploy') {
  description('Deploys the last successful build; production waits for an approval')
  properties {
    pipelineTriggers { triggers { upstream { upstreamProjects('orders/test'); threshold('SUCCESS') } } }
  }
  definition {
    cps {
      sandbox()
      script('''
pipeline {
    agent { label 'dotnet' }
    parameters {
        choice(name: 'ENVIRONMENT', choices: ['staging', 'production'], description: 'Where to deploy')
    }
    stages {
        stage('Fetch the build') {
            steps {
                copyArtifacts projectName: 'orders/build', selector: lastSuccessful(), filter: 'out/orders-api.tgz'
            }
        }
        stage('Approve') {
            when { expression { params.ENVIRONMENT == 'production' } }
            steps {
                timeout(time: 30, unit: 'MINUTES') {
                    input message: 'Deploy orders to production?', ok: 'Deploy'
                }
            }
        }
        stage('Deploy') {
            steps {
                withCredentials([string(credentialsId: 'deploy-token', variable: 'DEPLOY_TOKEN')]) {
                    sh 'mkdir -p /deploy/orders/$ENVIRONMENT && tar xzf out/orders-api.tgz -C /deploy/orders/$ENVIRONMENT'
                }
            }
        }
    }
}
''')
    }
  }
}

// 3. An application with its database: EF Core migrations from the Jenkinsfile, and the reporting
// database that is still a folder of SQL scripts run by a freestyle job.
folder('shop') { description('The shop and its databases') }

pipelineJob('shop/shop-db') {
  description('Build, EF Core migrations bundle, migrate, deploy')
  definition {
    cpsScm {
      scm {
        git {
          remote { url("${gitea}/shop-db.git"); credentials('gitea') }
          branch('*/main')
        }
      }
      scriptPath('Jenkinsfile')
      lightweight()
    }
  }
}

freeStyleJob('shop/reporting-db') {
  description('Runs the SQL scripts of the reporting database, every Sunday night')
  label('dotnet')
  parameters {
    stringParam('SQL_SERVER', 'mssql', 'The SQL Server to run the scripts on')
  }
  scm {
    git {
      remote { url("${gitea}/shop-db.git"); credentials('gitea') }
      branch('*/main')
    }
  }
  triggers { cron('H 1 * * 0') }
  wrappers {
    timestamps()
    credentialsBinding { usernamePassword('DB_USER', 'DB_PASSWORD', 'shop-sql') }
  }
  steps {
    shell('''for f in sql/*.sql; do
  echo "Running $f"
  sqlcmd -S "$SQL_SERVER" -U "$DB_USER" -P "$DB_PASSWORD" -C -b -i "$f"
done''')
  }
}

// 4. Legacy: .NET Framework on a Windows machine, a scripted pipeline with a shared library, a
// matrix job and a disabled job in a folder nobody opens any more.
folder('legacy') { description('Jobs from the old build server') }
folder('legacy/archive') { description('Not used, not deleted') }

freeStyleJob('legacy/billing') {
  description('Billing, .NET Framework 4.8: NuGet restore and MSBuild on the Windows machine')
  label('windows')
  customWorkspace('C:\\builds\\billing')
  logRotator { numToKeep(30) }
  parameters {
    stringParam('VERSION', '1.0.0', 'Version to stamp on the build')
    booleanParam('SIGN', false, 'Sign the assemblies')
  }
  scm {
    git {
      remote { url("${gitea}/legacy-billing.git"); credentials('gitea') }
      branch('*/main')
    }
  }
  triggers { scm('H/5 * * * *') }
  wrappers {
    timestamps()
    timeout { absolute(30) }
    credentialsBinding { string('DEPLOY_TOKEN', 'deploy-token') }
  }
  steps {
    batchFile('nuget restore Billing.sln')
  }
  configure { project ->
    project / 'builders' << 'hudson.plugins.msbuild.MsBuildBuilder' {
      msBuildName('MSBuild 16')
      msBuildFile('Billing.sln')
      cmdLineArgs('/p:Configuration=Release /p:Version=%VERSION%')
      buildVariablesAsProperties(false)
      continueOnBuildFailure(false)
      unstableIfWarnings(false)
    }
    project / 'builders' << 'hudson.tasks.BatchFile' {
      command('if "%SIGN%"=="true" signtool sign /a Billing\\bin\\Release\\Billing.exe')
    }
  }
  publishers {
    archiveArtifacts('Billing/bin/Release/**')
    mailer('billing-team@example.com', false, true)
    downstream('legacy/archive/old-installer', 'SUCCESS')
  }
}

pipelineJob('legacy/nightly-scripted') {
  description('A scripted pipeline with the team library: build, checks in parallel, notify on failure')
  definition {
    cps {
      sandbox()
      script('''
@Library('build-lib') _

properties([
    parameters([string(name: 'SOLUTION', defaultValue: 'orders.sln', description: 'Solution to build')]),
    pipelineTriggers([cron('H 2 * * 1-5')])
])

node('dotnet') {
    try {
        stage('Checkout') {
            git url: 'http://gitea:3000/stagetwo/orders.git', branch: 'main', credentialsId: 'gitea'
        }
        stage('Build') {
            dotnetBuild(solution: params.SOLUTION ?: 'orders.sln', test: false)
            stash name: 'source', includes: '**'
        }
        stage('Checks') {
            parallel(
                unit: {
                    node('dotnet') {
                        unstash 'source'
                        sh 'dotnet test orders.sln -c Release'
                    }
                },
                format: {
                    sh 'dotnet format orders.sln --verify-no-changes || echo "the code is not formatted"'
                }
            )
        }
        def projects = ['src/Orders.Core', 'src/Orders.Api']
        stage('Package') {
            for (p in projects) {
                sh "dotnet pack ${p} -c Release --no-build -o out/packages || true"
            }
            archiveArtifacts artifacts: 'out/packages/*.nupkg', allowEmptyArchive: true
        }
    } catch (err) {
        notifyTeam("The nightly build failed: ${err}")
        throw err
    } finally {
        cleanWs()
    }
}
''')
    }
  }
}

matrixJob('legacy/billing-matrix') {
  description('Billing in Debug and Release on every Windows machine')
  axes {
    label('label', 'windows')
    text('CONFIGURATION', 'Debug', 'Release')
  }
  scm {
    git {
      remote { url("${gitea}/legacy-billing.git"); credentials('gitea') }
      branch('*/main')
    }
  }
  steps {
    batchFile('nuget restore Billing.sln\r\nmsbuild Billing.sln /p:Configuration=%CONFIGURATION%')
  }
}

freeStyleJob('legacy/archive/old-installer') {
  description('The MSI installer, made with WiX 3. Disabled since the move to ClickOnce.')
  disabled()
  label('windows')
  steps {
    batchFile('"%WIX%bin\\candle.exe" installer\\Billing.wxs -o obj\\\r\n"%WIX%bin\\light.exe" obj\\Billing.wixobj -o out\\Billing.msi')
  }
  publishers {
    archiveArtifacts('out/*.msi')
  }
}
