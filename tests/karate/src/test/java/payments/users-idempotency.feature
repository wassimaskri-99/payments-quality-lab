@smoke @regression
Feature: Payers — idempotency of POST /users (Idempotency-Key)

  # Mangopay side (how many calls really reached it) is checked in resilience/idempotency-provider.feature.

  Background:
    * url baseUrl
    * callonce read('classpath:common/setup.feature')

  Scenario: same key + same body (double click) replays the first answer byte for byte
    * def key = data.key()
    * def payer = data.payer()
    Given path 'users'
    And header Idempotency-Key = key
    And request payer
    When method post
    Then status 201
    And match karate.response.header('Idempotent-Replayed') == 'false'
    * def first = response
    Given path 'users'
    And header Idempotency-Key = key
    And request payer
    When method post
    Then status 201
    And match karate.response.header('Idempotent-Replayed') == 'true'
    And match response == first

  Scenario: same key + another body is refused with 422, and the first answer is still replayed afterwards
    * def key = data.key()
    * def payer = data.payer()
    * def result = call read('classpath:common/create-payer.feature') { key: '#(key)', payer: '#(payer)' }
    Given path 'users'
    And header Idempotency-Key = key
    And request { firstName: 'Other', lastName: '#(payer.lastName)', email: '#(payer.email)' }
    When method post
    Then status 422
    And match response == contract.schema('Error')
    And match response.code == 'IDEMPOTENCY_KEY_REUSED'
    Given path 'users'
    And header Idempotency-Key = key
    And request payer
    When method post
    Then status 201
    And match response.id == result.created.id

  Scenario: 5 identical calls at the same time create one payer
    * def key = data.key()
    * def concurrent = read('classpath:common/concurrent.js')
    * def results = concurrent({ url: baseUrl + '/users', headers: { 'Idempotency-Key': key }, body: data.payer(), times: 5 })
    * match each results contains { status: 201 }
    * def ids = karate.distinct(karate.map(results, function(r){ return r.body.id }))
    * match ids == '#[1]'
    * def fresh = karate.filter(results, function(r){ return r.replayed == 'false' })
    * match fresh == '#[1]'

  Scenario: missing Idempotency-Key is refused
    Given path 'users'
    And request data.payer()
    When method post
    Then status 400
    And match response == contract.schema('Error')
    And match response.code == 'IDEMPOTENCY_KEY_REQUIRED'

  Scenario Outline: Idempotency-Key refused — <case>
    Given path 'users'
    And header Idempotency-Key = <key>
    And request data.payer()
    When method post
    Then status 400
    And match response == contract.schema('Error')
    # the header is checked by the route schema or by the use case, depending on the case: both answer 400
    And match response.code == '#? _ == "IDEMPOTENCY_KEY_REQUIRED" || _ == "VALIDATION_ERROR"'

    Examples:
      | case                     | key                        |
      | 15 characters            | data.keyOfLength(15)       |
      | 65 characters            | data.keyOfLength(65)       |
      | space inside             | 'key with spaces 0000'     |
      | forbidden character      | 'key.with.dots.000000'     |

  Scenario Outline: Idempotency-Key accepted — <case>
    Given path 'users'
    And header Idempotency-Key = <key>
    And request data.payer()
    When method post
    Then status 201

    Examples:
      | case                | key                              |
      | 16 characters       | data.keyOfLength(16)             |
      | 64 characters       | data.keyOfLength(64)             |
      | dashes, underscores | 'Key_with-dash_' + data.key()    |
