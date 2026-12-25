@smoke @regression
Feature: Correlation — X-Request-Id on every response, success or error

  Background:
    * url baseUrl
    * callonce read('classpath:common/setup.feature')
    * def uuidPattern = '#regex [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'

  Scenario: generated when the client sends none, different for every call
    Given path 'health'
    When method get
    Then status 200
    * def first = karate.response.header('X-Request-Id')
    And match first == uuidPattern
    Given path 'health'
    When method get
    Then status 200
    And match karate.response.header('X-Request-Id') != first

  Scenario: a valid UUID sent by the client comes back unchanged
    * def requestId = data.uuid()
    Given path 'ready'
    And header X-Request-Id = requestId
    When method get
    Then status 200
    And match karate.response.header('X-Request-Id') == requestId

  Scenario Outline: an invalid value is replaced by a new UUID, never rejected — <case>
    Given path 'health'
    And header X-Request-Id = '<value>'
    When method get
    Then status 200
    And match karate.response.header('X-Request-Id') == uuidPattern
    And match karate.response.header('X-Request-Id') != '<value>'

    Examples:
      | case          | value                                     |
      | not a uuid    | not-a-uuid                                |
      | html          | <script>alert(1)</script>                 |
      | uuid too long | 3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90-0000 |

  Scenario: present on a 400 validation error
    Given path 'users'
    And header Idempotency-Key = data.key()
    And request { firstName: '', lastName: 'Lovelace', email: '#(data.email())' }
    When method post
    Then status 400
    And match karate.response.header('X-Request-Id') == uuidPattern

  Scenario: present on a 401 without a session
    Given path 'users', 'usr_000000000000'
    When method get
    Then status 401
    And match karate.response.header('X-Request-Id') == uuidPattern

  Scenario: present on a 404 for an unknown payer
    * def me = call read('classpath:common/session.feature')
    * configure headers = { Cookie: '#(me.cookie)' }
    Given path 'users', 'usr_000000000000'
    When method get
    Then status 404
    And match karate.response.header('X-Request-Id') == uuidPattern

  Scenario: present on a 404 for an unknown route
    Given path 'no-such-route'
    When method get
    Then status 404
    And match karate.response.header('X-Request-Id') == uuidPattern

  Scenario: present on a 422 idempotency conflict, with the id the client sent
    * def requestId = data.uuid()
    * def created = call read('classpath:common/create-payer.feature')
    Given path 'users'
    And header Idempotency-Key = created.key
    And header X-Request-Id = requestId
    And request { firstName: 'Other', lastName: 'Lovelace', email: '#(data.email())' }
    When method post
    Then status 422
    And match karate.response.header('X-Request-Id') == requestId
