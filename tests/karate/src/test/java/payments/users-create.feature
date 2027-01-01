@smoke @regression
Feature: Payers — create (POST /users) and read back (GET /users/{id})

  Background:
    * url baseUrl
    * callonce read('classpath:common/setup.feature')

  Scenario: a new payer is created, matches the User schema and echoes what was sent
    * def payer = data.payer()
    Given path 'users'
    And header Idempotency-Key = data.key()
    And request payer
    When method post
    Then status 201
    And match response == contract.schema('User')
    And match response contains { firstName: '#(payer.firstName)', lastName: '#(payer.lastName)', email: '#(payer.email)' }
    And match karate.response.header('Idempotent-Replayed') == 'false'
    And match karate.response.header('Content-Type') contains 'application/json'

  # Nobody can sign in as a payer of POST /users: it is read back with a session of the test hooks. The same checks without
  # them, for a payer who has an account, are in accounts.feature.
  @test-hooks
  Scenario: the payer read back is exactly the one created
    * def result = call read('classpath:common/create-payer.feature')
    * def owner = call read('classpath:common/test-session.feature') { role: 'user', payerId: '#(result.created.id)' }
    * configure headers = { Cookie: '#(owner.cookie)' }
    Given path 'users', result.created.id
    When method get
    Then status 200
    And match response == contract.schema('User')
    And match response == result.created

  Scenario: two different keys with the same body create two payers (no deduplication by content)
    * def payer = data.payer()
    * def first = call read('classpath:common/create-payer.feature') { payer: '#(payer)' }
    * def second = call read('classpath:common/create-payer.feature') { payer: '#(payer)' }
    * match first.created.id != second.created.id
    * match first.created.providerUserId != second.created.providerUserId

  @test-hooks
  Scenario: the 100-character names and the 254-character email are kept intact
    * def payer = { firstName: '#(data.repeat("a", 100))', lastName: '#(data.repeat("b", 100))', email: '#(data.emailOfLength(254))' }
    * def result = call read('classpath:common/create-payer.feature') { payer: '#(payer)' }
    * def owner = call read('classpath:common/test-session.feature') { role: 'user', payerId: '#(result.created.id)' }
    * configure headers = { Cookie: '#(owner.cookie)' }
    Given path 'users', result.created.id
    When method get
    Then status 200
    And match response contains payer

  @test-hooks
  Scenario: accents and non-Latin letters are stored and read back unchanged
    * def payer = { firstName: 'Zoé-Hélène', lastName: 'Ben Salah وسيم', email: '#(data.email())' }
    * def result = call read('classpath:common/create-payer.feature') { payer: '#(payer)' }
    * def owner = call read('classpath:common/test-session.feature') { role: 'user', payerId: '#(result.created.id)' }
    * configure headers = { Cookie: '#(owner.cookie)' }
    Given path 'users', result.created.id
    When method get
    Then status 200
    And match response contains { firstName: 'Zoé-Hélène', lastName: 'Ben Salah وسيم' }
