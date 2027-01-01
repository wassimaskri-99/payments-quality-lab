@ignore
Feature: Reusable step — wait until the ledger holds `count` entries of a resource, returned as `entries`

  Scenario:
    * configure retry = { count: 40, interval: 500 }
    Given url ledgerUrl
    And path 'entries'
    And param resourceId = resourceId
    And retry until responseStatus == 200 && response.length >= count
    When method get
    * def entries = response
