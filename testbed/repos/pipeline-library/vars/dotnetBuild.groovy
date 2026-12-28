// dotnetBuild(solution: 'x.sln', configuration: 'Release', test: true)
def call(Map args = [:]) {
    def solution = args.solution ?: error('dotnetBuild: solution is required')
    def configuration = args.configuration ?: 'Release'
    sh "dotnet restore ${solution}"
    sh "dotnet build ${solution} -c ${configuration} --no-restore"
    if (args.get('test', true)) {
        sh "dotnet test ${solution} -c ${configuration} --no-build"
    }
}
