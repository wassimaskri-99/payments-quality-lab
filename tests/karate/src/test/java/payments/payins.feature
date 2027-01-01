@smoke @regression
Feature: Card pay-ins — start (POST /payins) and read (GET /payins/{id})

  # Their result (webhook confirmed by Mangopay) is in resilience/card-payin.feature.

  Background:
    * url baseUrl
    * callonce read('classpath:common/setup.feature')
    * def me = callonce read('classpath:common/session.feature')
    * configure headers = { Cookie: '#(me.cookie)' }
    * def payment = function(changes){ return karate.merge({ payerId: 'usr_000000000000', amount: { value: 2500, currency: 'EUR' }, returnUrl: 'http://localhost:5173/paiements/retour' }, changes || {}) }

  Scenario: a payment starts as CREATED with the page of Mangopay to go to, and is read back identical
    * def started = call read('classpath:common/create-payin.feature')
    * match started.payin == contract.schema('Payin')
    * match started.payin contains started.payment
    * match started.payin contains { status: 'CREATED', redirectUrl: '#regex https?://.+' }
    * configure headers = { Cookie: '#(started.cookie)' }
    Given path 'payins', started.payin.id
    When method get
    Then status 200
    And match response == started.payin

  Scenario: same key — the same payment is replayed, another amount is refused
    * def key = data.key()
    * def started = call read('classpath:common/create-payin.feature') { key: '#(key)' }
    * configure headers = { Cookie: '#(started.cookie)' }
    Given path 'payins'
    And header Idempotency-Key = key
    And request started.payment
    When method post
    Then status 201
    And match karate.response.header('Idempotent-Replayed') == 'true'
    And match response == started.payin
    * def other = started.payment
    * set other.amount.value = 9900
    Given path 'payins'
    And header Idempotency-Key = key
    And request other
    When method post
    Then status 422
    And match response.code == 'IDEMPOTENCY_KEY_REUSED'

  Scenario: 5 identical calls at the same time start one payment
    * def headers = { 'Idempotency-Key': '#(data.key())', Cookie: '#(me.cookie)' }
    * def results = concurrent.post(baseUrl + '/payins', headers, payment({ payerId: me.user.id }), 5)
    * match each results contains { status: 201 }
    * match karate.distinct(karate.map(results, function(r){ return r.body.id })) == '#[1]'

  Scenario: a payer nobody knows cannot pay
    Given path 'payins'
    And header Idempotency-Key = data.key()
    And request payment()
    When method post
    Then status 422
    And match response == contract.schema('Error')
    And match response.code == 'PAYER_NOT_FOUND'

  Scenario: missing Idempotency-Key is refused
    Given path 'payins'
    And request payment()
    When method post
    Then status 400
    And match response.code == 'IDEMPOTENCY_KEY_REQUIRED'

  Scenario Outline: invalid payment is refused — <case>
    Given path 'payins'
    And header Idempotency-Key = data.key()
    And request payment(<changes>)
    When method post
    Then status 400
    And match response == contract.schema('Error')
    And match response.code == 'VALIDATION_ERROR'

    Examples:
      | case                  | changes                                                       |
      | 0 cent                | { amount: { value: 0, currency: 'EUR' } }                     |
      | negative amount       | { amount: { value: -1, currency: 'EUR' } }                    |
      | above the limit       | { amount: { value: 1000001, currency: 'EUR' } }               |
      | decimal amount        | { amount: { value: 25.5, currency: 'EUR' } }                  |
      | amount as text        | { amount: { value: '2500', currency: 'EUR' } }                |
      | unknown currency      | { amount: { value: 2500, currency: 'TND' } }                  |
      | malformed payer id    | { payerId: 'abc' }                                            |
      | card number           | { cardNumber: '4970107111111119' }                            |
      | script as return URL  | { returnUrl: 'javascript:alert(1)' }                          |
      | return URL too long   | { returnUrl: 'https://a.co/' + data.repeat('x', 208) }        |

  Scenario Outline: <case> gives 404 NOT_FOUND
    Given path 'payins', '<id>'
    When method get
    Then status 404
    And match response == contract.schema('Error')
    And match response.code == 'NOT_FOUND'

    Examples:
      | case                 | id               |
      | unknown id           | pay_000000000000 |
      | malformed id         | abc              |
      | id of a payer        | usr_000000000000 |
