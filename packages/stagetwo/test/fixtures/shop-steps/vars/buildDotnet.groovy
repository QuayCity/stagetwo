def call(Map config = [:]) {
  def sln = config.solution ?: 'app.sln'
  bat "dotnet build ${sln} -c ${config.configuration ?: 'Release'}"
}
