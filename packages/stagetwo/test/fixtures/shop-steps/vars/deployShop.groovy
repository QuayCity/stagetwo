def call(Map config = [:]) {
  stage('Deploy') {
    withCredentials([string(credentialsId: 'shop-db-url', variable: 'DB_URL')]) {
      sh 'deploy.sh'
    }
  }
}
