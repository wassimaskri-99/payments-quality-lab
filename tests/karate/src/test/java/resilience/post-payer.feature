@ignore
Feature: Reusable step — POST /users with a given key, whatever the answer (argument: key; optional: payer)

  Scenario:
    * url baseUrl
    * def data = call read('classpath:common/data.js')
    Given path 'users'
    And header Idempotency-Key = key
    And request karate.get('payer', { firstName: 'Ada', lastName: 'Lovelace', email: 'karate.resilience@example.com' })
    When method post
