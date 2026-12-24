@ignore
Feature: Reusable step — create a payer and return it as `created` (with `key`, the Idempotency-Key used)

  Scenario:
    * url baseUrl
    * def data = Java.type('support.TestData').INSTANCE
    * def body = karate.get('payer', data.payer())
    * def key = karate.get('key', data.key())
    Given path 'users'
    And header Idempotency-Key = key
    And request body
    When method post
    Then status 201
    * def created = response
