@ignore
Feature: Reusable step — cut or restore the event bus of the API (argument: down, true or false)

  # Only with TEST_HOOKS=1, never on a deployed environment. Same switch as the Playwright tests.
  Scenario:
    Given url baseUrl
    And path '__test', 'event-bus'
    And request { down: '#(down)' }
    When method put
    Then status 204
