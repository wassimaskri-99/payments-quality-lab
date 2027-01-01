@smoke @regression
Feature: Access — nobody, somebody else, an admin (ADR 0014)

  Background:
    * url baseUrl
    * callonce read('classpath:common/setup.feature')
    * def owner = callonce read('classpath:common/create-payin.feature')
    * def other = callonce read('classpath:common/session.feature')

  Scenario Outline: without a session or with an invented one: 401 — GET <path>
    * def nobody = [null, 'session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA']
    * def path = '<path>'.replace('{payin}', owner.payin.id).replace('{payer}', owner.payin.payerId)
    * def answers = karate.map(nobody, function(cookie){ return karate.call('classpath:common/get-as.feature', { path: path, cookie: cookie }) })
    * match each answers contains { responseStatus: 401 }
    * match each answers[*].response == contract.schema('Error')
    * match each answers[*].response contains { code: 'UNAUTHENTICATED' }

    Examples:
      | path                  |
      | /session              |
      | /users/{payer}        |
      | /payins               |
      | /payins/{payin}       |
      | /admin/payins         |
      | /admin/payins/{payin} |
      | /admin/payers         |

  Scenario: nobody pays without a session, for a payer who exists too: 401
    Given path 'payins'
    And header Idempotency-Key = data.key()
    And request owner.payment
    When method post
    Then status 401
    And match response == contract.schema('Error')
    And match response.code == 'UNAUTHENTICATED'

  Scenario Outline: <what> of somebody else is answered like one that does not exist
    * configure headers = { Cookie: '#(other.cookie)' }
    Given path '<path>', <id>
    When method get
    Then status 404
    And match response == contract.schema('Error')
    * def theirs = response
    Given path '<path>', '<unknown>'
    When method get
    Then status 404
    And match response == theirs

    Examples:
      | what        | path   | id                  | unknown          |
      | the payment | payins | owner.payin.id      | pay_000000000000 |
      | the profile | users  | owner.payin.payerId | usr_000000000000 |

  Scenario: paying for somebody else is refused, with their Idempotency-Key and their body too
    * def key = data.key()
    * def theirs = call read('classpath:common/create-payin.feature') { key: '#(key)' }
    * configure headers = { Cookie: '#(other.cookie)' }
    Given path 'payins'
    And header Idempotency-Key = key
    And request theirs.payment
    When method post
    Then status 422
    And match response == contract.schema('Error')
    And match response.code == 'PAYER_NOT_FOUND'
    And match karate.toString(response) !contains theirs.payin.id

  Scenario Outline: a user is not an admin: 403 — <path>
    * configure headers = { Cookie: '#(owner.cookie)' }
    Given path '<path>'.replace('{payin}', owner.payin.id)
    When method get
    Then status 403
    And match response == contract.schema('Error')
    And match response.code == 'FORBIDDEN'

    Examples:
      | path                 |
      | admin/payins         |
      | admin/payins/{payin} |
      | admin/payers         |

  @test-hooks
  Scenario: an admin reads the payment and the payer of anybody, and cannot pay for them
    * def admin = call read('classpath:common/test-session.feature') { role: 'admin' }
    * configure headers = { Cookie: '#(admin.cookie)' }
    Given path 'payins', owner.payin.id
    When method get
    Then status 200
    And match response == owner.payin
    Given path 'users', owner.payin.payerId
    When method get
    Then status 200
    And match response == contract.schema('User')
    Given path 'payins'
    And header Idempotency-Key = data.key()
    And request owner.payment
    When method post
    Then status 422
    And match response.code == 'PAYER_NOT_FOUND'
