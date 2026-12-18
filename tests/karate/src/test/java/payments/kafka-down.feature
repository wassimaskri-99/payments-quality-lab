@kafka-down
Feature: Mangopay webhook while Kafka is down (ADR 0008)

  # needs an API started with TEST_HOOKS=1; -Dpersistence=memory or postgres chooses the scenario (PaymentsApiTest.java)
  Background:
    * url baseUrl
    * def notification = { EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: '#("payin_karate_down_" + java.lang.System.currentTimeMillis())', Date: '1765980000' }
    * configure afterScenario = function(){ karate.http(baseUrl + '/__test/event-bus').put({ down: false }) }
    Given path '__test', 'event-bus'
    And request { down: true }
    When method put
    Then status 204

  @kafka-down-not-postgres
  Scenario: memory - nothing can keep the event, so it is refused and the retry of Mangopay is published
    Given path 'hooks', 'mangopay'
    And params notification
    When method get
    Then status 503
    And match response contains { code: 'EVENT_BUS_UNAVAILABLE' }

    Given path 'ready'
    When method get
    Then status 503
    And match response contains { code: 'NOT_READY' }

    Given path '__test', 'event-bus'
    And request { down: false }
    When method put
    Then status 204

    Given path 'hooks', 'mangopay'
    And params notification
    When method get
    Then status 200
    And match response == { status: 'published' }

  @kafka-down-not-memory
  Scenario: PostgreSQL - the outbox keeps the event, the API stays ready and the retry is a duplicate
    Given path 'hooks', 'mangopay'
    And params notification
    When method get
    Then status 200
    And match response == { status: 'published' }

    Given path 'ready'
    When method get
    Then status 200
    And match response contains { status: 'ready' }

    Given path 'hooks', 'mangopay'
    And params notification
    When method get
    Then status 200
    And match response == { status: 'duplicate' }
