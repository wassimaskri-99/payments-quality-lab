@ignore
Feature: Reusable step — the sums of the ledger in EUR, returned as `eur` (optional: debits, wait until they reach this)

  Scenario:
    * def expected = karate.get('debits', null)
    * def eurOf = function(totals){ var found = karate.filter(totals, function(t){ return t.currency == 'EUR' }); return found.length ? found[0] : { currency: 'EUR', credits: 0, debits: 0 } }
    * configure headers = null
    * configure retry = { count: 40, interval: 250 }
    Given url ledgerUrl
    And path 'totals'
    And retry until responseStatus == 200 && (expected == null || eurOf(response).debits == expected)
    When method get
    * def eur = eurOf(response)
