Feature: Payers - payments-api (create, idempotency, read, validation)

  Background:
    * url baseUrl
    * def newKey = function(){ return java.util.UUID.randomUUID() + '' }
    * def payer = { firstName: 'Wassim', lastName: 'Askri', email: 'wassim@example.com' }
    # same shape as the User schema of contracts/payments-api.yaml (no extra field allowed)
    * def userSchema =
      """
      {
        id: '#regex usr_[a-z0-9]{12}',
        firstName: '#string',
        lastName: '#string',
        email: '#string',
        providerUserId: '#string',
        createdAt: '#string'
      }
      """

  Scenario: health check
    Given path 'health'
    When method get
    Then status 200
    And match response.status == 'ok'
    And match response.providerMode == '#? _ == "mock" || _ == "sandbox"'
    And assert responseTime < 500
    And match karate.response.header('X-Request-Id') == '#uuid'

  Scenario: readiness returns the X-Request-Id sent by the client
    * def requestId = java.util.UUID.randomUUID() + ''
    Given path 'ready'
    And header X-Request-Id = requestId
    When method get
    Then status 200
    And match response == { status: 'ready', eventBus: '#? _ == "kafka" || _ == "memory"' }
    And match karate.response.header('X-Request-Id') == requestId

  Scenario: create a payer, replay the same call, refuse the key with another body, read it back
    * def key = newKey()

    # 1. create
    Given path 'users'
    And header Idempotency-Key = key
    And request payer
    When method post
    Then status 201
    And match response == userSchema
    And match karate.response.header('Idempotent-Replayed') == 'false'
    * def userId = response.id

    # 2. same key + same body (double click on "Pay"): same payer, nothing created
    Given path 'users'
    And header Idempotency-Key = key
    And request payer
    When method post
    Then status 201
    And match response.id == userId
    And match karate.response.header('Idempotent-Replayed') == 'true'

    # 3. same key + another body: refused
    Given path 'users'
    And header Idempotency-Key = key
    And request { firstName: 'Autre', lastName: 'Askri', email: 'wassim@example.com' }
    When method post
    Then status 422
    And match response == { code: 'IDEMPOTENCY_KEY_REUSED', message: '#string' }

    # 4. read back
    Given path 'users', userId
    When method get
    Then status 200
    And match response == userSchema
    And match response.id == userId

  Scenario: missing Idempotency-Key is refused before calling Mangopay
    Given path 'users'
    And request payer
    When method post
    Then status 400
    And match response == { code: 'IDEMPOTENCY_KEY_REQUIRED', message: '#string' }

  Scenario Outline: invalid body is refused with 400 - <case>
    Given path 'users'
    And header Idempotency-Key = newKey()
    And request <body>
    When method post
    Then status 400
    And match response == { code: 'VALIDATION_ERROR', message: '#string' }

    Examples:
      | case            | body                                                              |
      | invalid email   | { firstName: 'W', lastName: 'A', email: 'pas-un-email' }          |
      | empty firstName | { firstName: '', lastName: 'A', email: 'a@b.co' }                 |
      | missing email   | { firstName: 'W', lastName: 'A' }                                 |
      | unknown field   | { firstName: 'W', lastName: 'A', email: 'a@b.co', iban: 'FR76' }  |

  Scenario Outline: unreadable body is refused with 400, never 500 - <case>
    Given path 'users'
    And header Idempotency-Key = newKey()
    And header Content-Type = '<contentType>'
    And request '<body>'
    When method post
    Then status 400
    And match response == { code: 'VALIDATION_ERROR', message: '#string' }

    Examples:
      | case                     | contentType                       | body               |
      | malformed JSON           | application/json                  | {"firstName": "W", |
      | empty JSON body          | application/json                  |                    |
      | unsupported Content-Type | application/x-www-form-urlencoded | firstName=W        |

  Scenario: unknown payer gives 404
    Given path 'users', 'usr_000000000000'
    When method get
    Then status 404
    And match response == { code: 'NOT_FOUND', message: '#string' }
