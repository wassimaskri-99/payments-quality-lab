@ignore
Feature: Reusable step — the dashboard once no refund waits for its result, as `response` (argument: cookie of an admin)

  # `refundsWithoutResult` of the dashboard cannot say it: it only counts the refunds that are late (5 minutes).
  Scenario:
    * configure headers = null
    * configure retry = { count: 40, interval: 250 }
    Given url baseUrl
    And path 'admin', 'payins'
    And param refundStatus = 'CREATED'
    And header Cookie = cookie
    And retry until responseStatus == 200 && response.items.length == 0
    When method get
    Given path 'admin', 'dashboard'
    And header Cookie = cookie
    When method get
    Then status 200
