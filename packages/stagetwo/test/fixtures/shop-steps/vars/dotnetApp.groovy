def call(Map config) {
  pipeline {
    agent any
    stages {
      stage('Build') {
        steps {
          sh "make ${config.target}"
        }
      }
      stage('Test') {
        steps {
          sh 'make test'
        }
      }
    }
  }
}
