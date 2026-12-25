@ignore
Feature: Reusable step — POST /users with a given key, whatever the answer (argument: key; optional: payer)

  # Unlike create-payer.feature, it does not expect a 201: the resilience scenarios check 502 / 504 themselves.
  Scenario:
    * url baseUrl
    * def data = Java.type('support.TestData').INSTANCE
    Given path 'users'
    And header Idempotency-Key = key
    And request karate.get('payer', data.payer())
    When method post
