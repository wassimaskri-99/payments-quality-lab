@regression
Feature: Dashboard — GET /admin/dashboard

  Background:
    * url baseUrl
    * callonce read('classpath:common/setup.feature')

  Scenario: a user does not see it, nobody either
    * def me = call read('classpath:common/session.feature')
    * def get = function(cookie){ return karate.call('classpath:common/get-as.feature', { path: '/admin/dashboard', cookie: cookie }) }
    * match get(me.cookie).responseStatus == 403
    * match get(null).responseStatus == 401

  @test-hooks
  Scenario: the last 24 hours when no period is asked, and a ledger that is not there is told, not hidden
    * def admin = call read('classpath:common/test-session.feature') { role: 'admin' }
    * configure headers = { Cookie: '#(admin.cookie)' }
    Given path 'admin', 'dashboard'
    When method get
    Then status 200
    And match response == contract.schema('Dashboard')
    * def ms = function(date){ return java.time.Instant.parse(date).toEpochMilli() }
    * match ms(response.to) - ms(response.from) == 24 * 3600 * 1000
    * def told = karate.filter(response.alerts, function(a){ return a == 'LEDGER_UNAVAILABLE' }).length == 1
    * match told == (response.ledger == null)

  @test-hooks
  Scenario Outline: a period that makes no sense is refused — <case>
    * def admin = callonce read('classpath:common/test-session.feature') { role: 'admin' }
    * configure headers = { Cookie: '#(admin.cookie)' }
    Given path 'admin', 'dashboard'
    And params <params>
    When method get
    Then status 400
    And match response == contract.schema('Error')
    And match response.code == 'VALIDATION_ERROR'

    Examples:
      | case                  | params                                                         |
      | not a date            | { from: 'yesterday' }                                          |
      | the end before        | { from: '2026-12-02T00:00:00Z', to: '2026-12-01T00:00:00Z' }   |
      | more than 90 days     | { from: '2026-01-01T00:00:00Z', to: '2026-12-01T00:00:00Z' }   |
      | an unknown parameter  | { day: '2026-12-25' }                                          |
