@resilience @parallel=false
Feature: Resilience — what really reaches Mangopay (idempotency and correlation seen from the provider side)

  Background:
    * if (!wiremockUrl) karate.abort()
    * url baseUrl
    * callonce read('classpath:common/setup.feature')
    * call read('classpath:common/wiremock.feature@reset')
    * def callsToMangopay = function(){ return karate.call('classpath:common/wiremock.feature@userCalls') }

  Scenario: a replayed call (same key, same body) reaches Mangopay once, with the client's key
    * def key = data.key()
    * def payer = data.payer()
    * call read('classpath:common/create-payer.feature') { key: '#(key)', payer: '#(payer)' }
    * call read('classpath:common/create-payer.feature') { key: '#(key)', payer: '#(payer)' }
    * def mangopay = callsToMangopay()
    * match mangopay.calls == '#[1]'
    * match mangopay.keys == [ '#(key)' ]

  Scenario: a refused call (422 key reused, 400 invalid body, 400 missing key) never reaches Mangopay
    * def key = data.key()
    * call read('classpath:common/create-payer.feature') { key: '#(key)' }
    * call read('classpath:common/wiremock.feature@reset')
    Given path 'users'
    And header Idempotency-Key = key
    And request data.payer()
    When method post
    Then status 422
    Given path 'users'
    And header Idempotency-Key = data.key()
    And request { firstName: '', lastName: 'Lovelace', email: '#(data.email())' }
    When method post
    Then status 400
    Given path 'users'
    And request data.payer()
    When method post
    Then status 400
    * match callsToMangopay().calls == '#[0]'

  Scenario: 5 concurrent calls with the same key reach Mangopay once
    * def concurrent = read('classpath:common/concurrent.js')
    * def results = concurrent({ url: baseUrl + '/users', headers: { 'Idempotency-Key': data.key() }, body: data.payer(), times: 5 })
    * match each results contains { status: 201 }
    * match callsToMangopay().calls == '#[1]'

  Scenario: the call to Mangopay carries the X-Request-Id of the API request
    * def requestId = data.uuid()
    Given path 'users'
    And header Idempotency-Key = data.key()
    And header X-Request-Id = requestId
    And request data.payer()
    When method post
    Then status 201
    * def mangopay = callsToMangopay()
    * match mangopay.calls[0].headers['X-Request-Id'] == requestId
