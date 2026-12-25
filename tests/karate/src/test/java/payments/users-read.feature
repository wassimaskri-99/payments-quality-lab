@regression
Feature: Payers — read (GET /users/{id}) errors

  Background:
    * url baseUrl
    * callonce read('classpath:common/setup.feature')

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

  Scenario: the 404 message never repeats personal data, only the id asked for
    Given path 'users', 'usr_000000000000'
    When method get
    Then status 404
    And match response.message contains 'usr_000000000000'
    And match response.message !contains '@'
