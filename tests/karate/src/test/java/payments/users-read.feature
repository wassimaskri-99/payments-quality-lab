@regression
Feature: Payers — read (GET /users/{id}) errors

  Background:
    * url baseUrl
    * callonce read('classpath:common/setup.feature')
    * def me = callonce read('classpath:common/session.feature')
    * configure headers = { Cookie: '#(me.cookie)' }

  Scenario Outline: <case> gives 404 NOT_FOUND, matching the Error schema
    Given path 'users', '<id>'
    When method get
    Then status 404
    And match response == contract.schema('Error')
    And match response.code == 'NOT_FOUND'

    Examples:
      | case                         | id               |
      | unknown id, valid format     | usr_000000000000 |
      | malformed id                 | abc              |
      | upper-case id                | usr_ABCDEFGHIJKL |
      | id one character too short   | usr_00000000000  |
      | id of another resource       | pay_000000000000 |

  Scenario Outline: the 404 message never repeats the id asked for: it can hold personal data
    Given path 'users', '<id>'
    When method get
    Then status 404
    And match response == { code: 'NOT_FOUND', message: 'User not found' }

    Examples:
      | id               |
      | usr_000000000000 |
      | ada@example.com  |
