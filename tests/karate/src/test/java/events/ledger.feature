@kafka
Feature: Events — a notification goes through Kafka to the ledger exactly once (ledger-worker view)

  # Needs the API and the ledger-worker on a real broker (KAFKA_BROKERS) and -DledgerUrl.

  Background:
    * if (!ledgerUrl) karate.abort()
    * url baseUrl
    * callonce read('classpath:common/setup.feature')
    * configure retry = { count: 30, interval: 500 }
    * def entriesOf =
      """
      function(rid) {
        var res = karate.http(ledgerUrl + '/entries').param('resourceId', rid).get();
        return res.body;
      }
      """

  Scenario: one notification = one ledger entry matching the Entry schema; Mangopay's retry adds nothing
    * def rid = data.resourceId()
    * def query = { EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: '#(rid)', Date: '#(data.unixTime())' }
    Given path 'hooks', 'mangopay'
    And params query
    When method get
    Then status 200
    Given url ledgerUrl
    And path 'entries'
    And param resourceId = rid
    And retry until response.length == 1
    When method get
    Then status 200
    And match each response == ledgerContract.schema('Entry')
    And match response[0] contains { type: 'PAYIN_NORMAL_SUCCEEDED', resourceId: '#(rid)' }
    # Mangopay retries the same notification
    Given url baseUrl
    And path 'hooks', 'mangopay'
    And params query
    When method get
    Then status 200
    And match response.status == 'duplicate'
    * java.lang.Thread.sleep(2000)
    * match entriesOf(rid) == '#[1]'

  Scenario: two events of one pay-in land on the same partition, in the order they were sent
    * def rid = data.resourceId()
    Given path 'hooks', 'mangopay'
    And params { EventType: 'PAYIN_NORMAL_CREATED', RessourceId: '#(rid)', Date: '1766000000' }
    When method get
    Then status 200
    Given path 'hooks', 'mangopay'
    And params { EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: '#(rid)', Date: '1766000001' }
    When method get
    Then status 200
    Given url ledgerUrl
    And path 'entries'
    And param resourceId = rid
    And retry until response.length == 2
    When method get
    Then status 200
    * def byOffset = karate.sort(response, function(e){ return parseInt(e.offset) })
    * match byOffset[*].type == ['PAYIN_NORMAL_CREATED', 'PAYIN_NORMAL_SUCCEEDED']
    * match byOffset[0].partition == byOffset[1].partition

  Scenario: the worker statistics match the Stats schema
    Given url ledgerUrl
    And path 'stats'
    When method get
    Then status 200
    And match response == ledgerContract.schema('Stats')
