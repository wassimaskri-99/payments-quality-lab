@regression @kafka-down @exclusive
Feature: Mangopay webhook while Kafka is down (ADR 0008)

  # Needs an API started with TEST_HOOKS=1. -Dpersistence=memory or postgres chooses the scenario (PaymentsApiTest.java).
  # @exclusive: the event bus is shared by every request of the API.

  Background:
    * url baseUrl
    * callonce read('classpath:common/setup.feature')
    * def eventBus = function(state){ karate.call('classpath:common/event-bus.feature', { down: state == 'down' }) }
    * configure afterScenario = function(){ eventBus('up') }
    * def notification = { EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: '#(data.resourceId())', Date: '#(data.unixTime())' }
    * eventBus('down')

  @kafka-down-not-postgres
  Scenario: memory — nothing can keep the event, so it is refused and the retry of Mangopay is published
    Given path 'hooks', 'mangopay'
    And params notification
    When method get
    Then status 503
    And match response == contract.schema('Error')
    And match response.code == 'EVENT_BUS_UNAVAILABLE'

    Given path 'ready'
    When method get
    Then status 503
    And match response == contract.schema('Error')
    And match response.code == 'NOT_READY'

    * eventBus('up')
    Given path 'hooks', 'mangopay'
    And params notification
    When method get
    Then status 200
    And match response == { status: 'published' }

  @kafka-down-not-memory
  Scenario: PostgreSQL — the outbox keeps the event, the API stays ready and the retry is a duplicate
    Given path 'hooks', 'mangopay'
    And params notification
    When method get
    Then status 200
    And match response == { status: 'published' }

    Given path 'ready'
    When method get
    Then status 200
    And match response == contract.schema('Ready')

    Given path 'hooks', 'mangopay'
    And params notification
    When method get
    Then status 200
    And match response == { status: 'duplicate' }
