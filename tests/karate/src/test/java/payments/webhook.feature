Feature: Mangopay webhook (GET ?EventType=&RessourceId=&Date=)

  Background:
    * url baseUrl
    * def payinId = 'payin_karate_' + java.lang.System.currentTimeMillis()

  # published = accepted for publication: PostgreSQL has stored the event, or Kafka already has it (memory) - ADR 0008
  Scenario: a notification is accepted once, Mangopay's retry is acknowledged as duplicate
    Given path 'hooks', 'mangopay'
    And params { EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: '#(payinId)', Date: '1765980000' }
    When method get
    Then status 200
    And match response == { status: 'published' }
    And assert responseTime < 2000

    Given path 'hooks', 'mangopay'
    And params { EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: '#(payinId)', Date: '1765980000' }
    When method get
    Then status 200
    And match response == { status: 'duplicate' }

  Scenario Outline: invalid notification is refused with 400 - <case>
    Given path 'hooks', 'mangopay'
    And params <query>
    When method get
    Then status 400
    And match response.code == 'VALIDATION_ERROR'

    Examples:
      | case                 | query                                                                        |
      | missing RessourceId  | { EventType: 'PAYIN_NORMAL_SUCCEEDED', Date: '1765980000' }                  |
      | Date not unix time   | { EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: 'p1', Date: '2025-12-17' } |
      | lower-case EventType | { EventType: 'payin_normal_succeeded', RessourceId: 'p1', Date: '1765980000' } |
