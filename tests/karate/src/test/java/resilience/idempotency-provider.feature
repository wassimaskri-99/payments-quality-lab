@resilience @exclusive
Feature: Resilience — what really reaches Mangopay (idempotency and correlation seen from the provider side)

  Background:
    * if (!wiremockUrl) karate.fail('@resilience needs -DwiremockUrl: use npm run test:karate:resilience')
    * url baseUrl
    * callonce read('classpath:common/setup.feature')
    * call read('classpath:common/wiremock.feature@reset')
    * def callsToMangopay = function(){ return karate.call('classpath:common/wiremock.feature@userCalls') }

  Scenario: a replayed call (same key, same body) reaches Mangopay once, with a key Mangopay accepts
    * def key = data.key()
    * def payer = data.payer()
    * call read('classpath:common/create-payer.feature') { key: '#(key)', payer: '#(payer)' }
    * call read('classpath:common/create-payer.feature') { key: '#(key)', payer: '#(payer)' }
    * def mangopay = callsToMangopay()
    * match mangopay.calls == '#[1]'
    # derived from the client's key (docs/adr/0012-mangopay-idempotency.md): Mangopay takes 16 to 36 letters, digits, dashes
    * match mangopay.keys == [ '#regex [A-Za-z0-9-]{16,36}' ]

  Scenario: created at Mangopay but answered too late — the retry gets 409 and the API finds the user already created
    * def user = { Id: '#(data.providerId("user"))' }
    * call read('classpath:common/wiremock.feature@processedOnce') { ms: '#(providerTimeoutMs * 2)', user: '#(user)' }
    * def res = call read('classpath:common/create-payer.feature')
    * match res.created.providerUserId == user.Id
    * def mangopay = callsToMangopay()
    * match mangopay.calls == '#[2]'
    * match mangopay.keys == '#[1]'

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
    * def results = concurrent.post(baseUrl + '/users', { 'Idempotency-Key': data.key() }, data.payer(), 5)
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

  # The API waits IDEMPOTENCY_WAIT_MS (1000 in this mode, scripts/karate.sh) for the first call, which lasts longer here.
  Scenario: a double click while Mangopay is slow — the second call gets 409 + Retry-After instead of hanging
    * call read('classpath:common/wiremock.feature@slow') { ms: '#(providerTimeoutMs * 2)' }
    * def results = concurrent.post(baseUrl + '/users', { 'Idempotency-Key': data.key() }, data.payer(), 2)
    * def second = karate.filter(results, function(r){ return r.status == 409 })
    * match results[*].status contains only [504, 409]
    * match second[0].body == contract.schema('Error')
    * match second[0].body.code == 'IDEMPOTENCY_REQUEST_IN_PROGRESS'
    * match second[0].headers['retry-after'] == '#regex [1-9][0-9]*'

  Scenario: the same key with another body while the first call is running — 422 at once, one payer asked to Mangopay
    * call read('classpath:common/wiremock.feature@slow') { ms: '#(providerTimeoutMs / 2)' }
    * def key = data.key()
    * def results = concurrent.postAll(baseUrl + '/users', { 'Idempotency-Key': key }, [ data.payer(), data.payer() ])
    * match results[*].status contains only [201, 422]
    * match callsToMangopay().calls == '#[1]'
