@regression
Feature: Payers — unreadable request bodies are a client error (400), never a server error (500)

  Background:
    * url baseUrl
    * callonce read('classpath:common/setup.feature')

  Scenario Outline: <case>
    Given path 'users'
    And header Idempotency-Key = data.key()
    And header Content-Type = '<contentType>'
    And request '<body>'
    When method post
    Then status 400
    And match response == contract.schema('Error')
    And match response.code == 'VALIDATION_ERROR'

    Examples:
      | case                     | contentType                       | body               |
      | malformed JSON           | application/json                  | {"firstName": "W", |
      | empty JSON body          | application/json                  |                    |
      | JSON with trailing comma | application/json                  | {"firstName":"W",} |
      | form-urlencoded body     | application/x-www-form-urlencoded | firstName=W        |
      | plain text body          | text/plain                        | hello              |

  # A body over 1 MiB is covered by Playwright (tests/integration/api/unreadable-body.spec.ts): the server closes
  # the connection while the client is still writing, which only a raw socket test can check without flakiness.
