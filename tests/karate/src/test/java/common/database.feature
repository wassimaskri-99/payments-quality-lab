@ignore
Feature: Reusable step — cut the services from PostgreSQL, or let them reach it again (argument: down, true or false)

  # tests/support/database-switch.ts, started by scripts/karate.sh outage
  Scenario:
    Given url databaseSwitchUrl
    And request { down: '#(down)' }
    When method put
    Then status 204
