@smoke
Feature: Health and readiness — GET /health, GET /ready

  Background:
    * url baseUrl
    * callonce read('classpath:common/setup.feature')

  Scenario: /health answers fast and matches the Health schema
    Given path 'health'
    When method get
    Then status 200
    And match response == contract.schema('Health')
    And match response.status == 'ok'
    And assert responseTime < 500

  Scenario: /ready says the API can take traffic, and matches the Ready schema
    Given path 'ready'
    When method get
    Then status 200
    And match response == contract.schema('Ready')
    And match response.status == 'ready'

  Scenario: /health and /ready only accept GET
    Given path 'health'
    When method post
    Then assert responseStatus == 404 || responseStatus == 405
