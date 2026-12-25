@kafka
Feature: Events — a notification goes through Kafka to the ledger exactly once (ledger-worker view)

  # Needs the API and the ledger-worker on a real broker (KAFKA_BROKERS) and -DledgerUrl.
  # "Nothing more was recorded" is proved with a last event of the same resource: Kafka keeps the order of a resource,
  # so once this one is in the ledger, everything sent before it has been processed. No fixed wait.

  Background:
    * if (!ledgerUrl) karate.fail('@kafka needs -DledgerUrl: use npm run test:karate:kafka')
    * url ledgerUrl
    * callonce read('classpath:common/setup.feature')
    * def rid = data.resourceId()
    * def notify = function(type, date){ return karate.call('classpath:common/notify.feature', { type: type, resourceId: rid, date: date }) }
    * def entriesOnce = function(count){ return karate.call('classpath:common/ledger-entries.feature', { resourceId: rid, count: count }).entries }

  Scenario: one notification = one ledger entry matching the Entry schema; Mangopay's retry adds nothing
    * match notify('PAYIN_NORMAL_CREATED', '1766000000').response == { status: 'published' }
    * match notify('PAYIN_NORMAL_CREATED', '1766000000').response == { status: 'duplicate' }
    * match notify('PAYIN_NORMAL_SUCCEEDED', '1766000060').response == { status: 'published' }
    * def entries = entriesOnce(2)
    * match each entries == ledgerContract.schema('Entry')
    * match entries[*].type == ['PAYIN_NORMAL_CREATED', 'PAYIN_NORMAL_SUCCEEDED']
    * match each entries contains { resourceId: '#(rid)' }

  Scenario: the events of one pay-in land on the same partition, in the order they were sent
    * notify('PAYIN_NORMAL_CREATED', '1766000000')
    * notify('PAYIN_NORMAL_SUCCEEDED', '1766000060')
    * def entries = entriesOnce(2)
    * match entries[*].type == ['PAYIN_NORMAL_CREATED', 'PAYIN_NORMAL_SUCCEEDED']
    * match entries[0].partition == entries[1].partition
    * assert parseInt(entries[0].offset) < parseInt(entries[1].offset)

  # Whatever the storage: memory refuses it (503) and the retry is published, postgres keeps it in the outbox.
  @kafka-down @exclusive
  Scenario: a notification sent while Kafka is down reaches the ledger once, after Mangopay's retry
    * def eventBus = function(state){ karate.call('classpath:common/event-bus.feature', { down: state == 'down' }) }
    * configure afterScenario = function(){ eventBus('up') }
    * eventBus('down')
    * def first = notify('PAYIN_NORMAL_CREATED', '1766000000')
    * def expected = persistence == 'postgres' ? 200 : 503
    * match first.responseStatus == expected
    * eventBus('up')
    * match notify('PAYIN_NORMAL_CREATED', '1766000000').responseStatus == 200
    * notify('PAYIN_NORMAL_SUCCEEDED', '1766000060')
    * def entries = entriesOnce(2)
    * match entries[*].type == ['PAYIN_NORMAL_CREATED', 'PAYIN_NORMAL_SUCCEEDED']

  Scenario: a resource the ledger does not know has no entry
    Given path 'entries'
    And param resourceId = rid
    When method get
    Then status 200
    And match response == []

  Scenario: a resourceId no entry can have is refused with 400
    Given path 'entries'
    And param resourceId = 'a' + String.fromCharCode(0) + 'b'
    When method get
    Then status 400
    And match response == ledgerContract.schema('Error')
    And match response.code == 'VALIDATION_ERROR'

  Scenario: the worker is up, and its statistics match the Stats schema
    Given path 'health'
    When method get
    Then status 200
    And match response == { status: 'ok' }
    Given path 'stats'
    When method get
    Then status 200
    And match response == ledgerContract.schema('Stats')
