@regression
Feature: Payers — input validation of POST /users (always 400 VALIDATION_ERROR, never 500, nothing created)

  Background:
    * url baseUrl
    * callonce read('classpath:common/setup.feature')

  Scenario Outline: invalid body is refused — <case>
    Given path 'users'
    And header Idempotency-Key = data.key()
    And request <body>
    When method post
    Then status 400
    And match response == contract.schema('Error')
    And match response.code == 'VALIDATION_ERROR'

    Examples:
      | case                     | body                                                                    |
      | missing firstName        | { lastName: 'Lovelace', email: 'ada@example.com' }                      |
      | missing lastName         | { firstName: 'Ada', email: 'ada@example.com' }                          |
      | missing email            | { firstName: 'Ada', lastName: 'Lovelace' }                              |
      | empty object             | {}                                                                      |
      | empty firstName          | { firstName: '', lastName: 'Lovelace', email: 'ada@example.com' }       |
      | blank firstName          | { firstName: '   ', lastName: 'Lovelace', email: 'ada@example.com' }    |
      | number as firstName      | { firstName: 42, lastName: 'Lovelace', email: 'ada@example.com' }       |
      | empty lastName           | { firstName: 'Ada', lastName: '', email: 'ada@example.com' }            |
      | null firstName           | { firstName: null, lastName: 'Lovelace', email: 'ada@example.com' }     |
      | unknown field            | { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com', iban: 'FR76' } |
      | email without @          | { firstName: 'Ada', lastName: 'Lovelace', email: 'not-an-email' }       |
      | email without domain     | { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@' }               |
      | email without local part | { firstName: 'Ada', lastName: 'Lovelace', email: '@example.com' }       |
      | email with a space       | { firstName: 'Ada', lastName: 'Lovelace', email: 'ada lovelace@example.com' } |
      | array instead of object  | []                                                                      |

  Scenario Outline: boundary refused — <field> of <length> characters
    * def body = data.payer()
    * set body.<field> = '<field>' == 'email' ? data.emailOfLength(<length>) : data.repeat('a', <length>)
    Given path 'users'
    And header Idempotency-Key = data.key()
    And request body
    When method post
    Then status 400
    And match response.code == 'VALIDATION_ERROR'

    Examples:
      | field     | length |
      | firstName | 101    |
      | lastName  | 101    |
      | email     | 255    |

  Scenario Outline: boundary accepted — <field> of <length> characters
    * def body = data.payer()
    * set body.<field> = '<field>' == 'email' ? data.emailOfLength(<length>) : data.repeat('a', <length>)
    Given path 'users'
    And header Idempotency-Key = data.key()
    And request body
    When method post
    Then status 201
    And match response == contract.schema('User')

    Examples:
      | field     | length |
      | firstName | 1      |
      | firstName | 100    |
      | lastName  | 1      |
      | lastName  | 100    |
      | email     | 254    |

  Scenario: a NUL character (PostgreSQL cannot store it) is refused before any call to Mangopay
    * def body = data.payer()
    * set body.firstName = 'Ada' + String.fromCharCode(0) + 'Lovelace'
    Given path 'users'
    And header Idempotency-Key = data.key()
    And request body
    When method post
    Then status 400
    And match response.code == 'VALIDATION_ERROR'

  Scenario: half of an emoji (lone surrogate) is refused
    * def raw = '{"firstName":"Ada\\ud83d","lastName":"Lovelace","email":"' + data.email() + '"}'
    Given path 'users'
    And header Idempotency-Key = data.key()
    And header Content-Type = 'application/json'
    And request raw
    When method post
    Then status 400
    And match response.code == 'VALIDATION_ERROR'

  Scenario: the error message never repeats the email that was refused (personal data)
    Given path 'users'
    And header Idempotency-Key = data.key()
    And request { firstName: 'Ada', lastName: 'Lovelace', email: 'secret.value@' }
    When method post
    Then status 400
    And match response.message !contains 'secret.value'
