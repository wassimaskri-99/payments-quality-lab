@smoke @regression
Feature: Mangopay webhook — GET /hooks/mangopay?EventType=&RessourceId=&Date=

  # Mangopay needs a 200 within 2 seconds and retries the same notification until it gets one.
  # What happens on the bus (Kafka, ledger) is in events/ledger.feature (@kafka).

  Background:
    * url baseUrl
    * callonce read('classpath:common/setup.feature')

  # published = accepted for publication: PostgreSQL has stored the event, or Kafka already has it (memory) - ADR 0008
  Scenario: a notification is accepted, and Mangopay's retry of it is acknowledged as a duplicate
    * def query = { EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: '#(data.resourceId())', Date: '#(data.unixTime())' }
    Given path 'hooks', 'mangopay'
    And params query
    When method get
    Then status 200
    And match response == contract.schema('HookAck')
    And match response.status == 'published'
    And assert responseTime < 2000
    Given path 'hooks', 'mangopay'
    And params query
    When method get
    Then status 200
    And match response == { status: 'duplicate' }

  Scenario Outline: same resource but <difference>: a new notification, not a duplicate
    * def rid = data.resourceId()
    Given path 'hooks', 'mangopay'
    And params { EventType: 'PAYIN_NORMAL_CREATED', RessourceId: '#(rid)', Date: '1766000000' }
    When method get
    Then status 200
    And match response.status == 'published'
    Given path 'hooks', 'mangopay'
    And params { EventType: '<eventType>', RessourceId: '#(rid)', Date: '<date>' }
    When method get
    Then status 200
    And match response.status == 'published'

    Examples:
      | difference         | eventType              | date       |
      | another event type | PAYIN_NORMAL_SUCCEEDED | 1766000000 |
      | another date       | PAYIN_NORMAL_CREATED   | 1766000001 |

  Scenario: Mangopay sends the same notification 5 times at once: one is accepted, the others are duplicates
    * def query = 'EventType=PAYIN_NORMAL_SUCCEEDED&RessourceId=' + data.resourceId() + '&Date=' + data.unixTime()
    * def results = concurrent.get(baseUrl + '/hooks/mangopay?' + query, 5)
    * match each results contains { status: 200 }
    * match results[*].body.status contains only ['published', 'duplicate', 'duplicate', 'duplicate', 'duplicate']

  Scenario: notifications out of order: SUCCEEDED before CREATED, both are accepted
    * def rid = data.resourceId()
    Given path 'hooks', 'mangopay'
    And params { EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: '#(rid)', Date: '1766000060' }
    When method get
    Then status 200
    And match response.status == 'published'
    Given path 'hooks', 'mangopay'
    And params { EventType: 'PAYIN_NORMAL_CREATED', RessourceId: '#(rid)', Date: '1766000000' }
    When method get
    Then status 200
    And match response.status == 'published'

  # A hook URL can receive any event type of docs.mangopay.com/webhooks/event-types. Refusing one would make Mangopay
  # retry it, and disable the hook after 100 failures in a row.
  Scenario Outline: another event type of Mangopay is accepted too — <eventType>
    Given path 'hooks', 'mangopay'
    And params { EventType: '<eventType>', RessourceId: '#(data.providerId("<resource>"))', Date: '#(data.unixTime())' }
    When method get
    Then status 200
    And match response == { status: 'published' }

    Examples:
      | eventType                                           | resource   |
      | PAYIN_NORMAL_FAILED                                 | payin      |
      | PAYIN_NORMAL_PROCESSING_STATUS_PENDING_SUCCEEDED    | payin      |
      | PAYIN_REFUND_CREATED                                | refund     |
      | PAYIN_REPUDIATION_CREATED                           | repudiation |
      | DISPUTE_ACTION_REQUIRED                             | dispute    |
      | USER_ACCOUNT_ACTIVATED                              | user       |
      | USER_KYC_REGULAR                                    | user       |

  # A refund that Mangopay does not confirm: it may be ours, with an answer that was lost (docs/adr/0015-refunds.md).
  Scenario Outline: the result of an unknown refund is refused as long as Mangopay does not confirm it — <eventType>
    Given path 'hooks', 'mangopay'
    And params { EventType: '<eventType>', RessourceId: '#(data.providerId("refund"))', Date: '#(data.unixTime())' }
    When method get
    Then status 502
    And match response == contract.schema('Error')
    And match response.code == '#regex PROVIDER_(UNAVAILABLE|REJECTED)'

    Examples:
      | eventType              |
      | PAYIN_REFUND_SUCCEEDED |
      | PAYIN_REFUND_FAILED    |

  Scenario Outline: boundary accepted — <case>
    Given path 'hooks', 'mangopay'
    And params { EventType: '<eventType>', RessourceId: '#(<rid>)', Date: '<date>' }
    When method get
    Then status 200

    Examples:
      | case                     | eventType              | rid                                               | date        |
      | 3-character EventType    | ABC                    | data.resourceId()                                 | 1766000000  |
      | 128-character resource   | PAYIN_NORMAL_SUCCEEDED | data.resourceIdOfLength(128) | 1766000000 |
      | 9-digit Date             | PAYIN_NORMAL_SUCCEEDED | data.resourceId()                                 | 999999999   |
      | 11-digit Date            | PAYIN_NORMAL_SUCCEEDED | data.resourceId()                                 | 17660000000 |

  Scenario Outline: invalid notification is refused with 400 — <case>
    Given path 'hooks', 'mangopay'
    And params <query>
    When method get
    Then status 400
    And match response == contract.schema('Error')
    And match response.code == 'VALIDATION_ERROR'

    Examples:
      | case                  | query                                                                                     |
      | missing EventType     | { RessourceId: 'p1', Date: '1766000000' }                                                 |
      | missing RessourceId   | { EventType: 'PAYIN_NORMAL_SUCCEEDED', Date: '1766000000' }                               |
      | missing Date          | { EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: 'p1' }                                |
      | lower-case EventType  | { EventType: 'payin_normal_succeeded', RessourceId: 'p1', Date: '1766000000' }            |
      | 2-character EventType | { EventType: 'AB', RessourceId: 'p1', Date: '1766000000' }                                |
      | Date not Unix time    | { EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: 'p1', Date: '2026-12-17' }            |
      | 8-digit Date          | { EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: 'p1', Date: '17660000' }              |
      | 12-digit Date         | { EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: 'p1', Date: '176600000000' }          |
      | empty RessourceId     | { EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: '', Date: '1766000000' }              |
      | 129-char RessourceId  | { EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: '#(data.repeat("r", 129))', Date: '1766000000' } |
      | NUL in RessourceId    | { EventType: 'PAYIN_NORMAL_SUCCEEDED', RessourceId: '#("a" + String.fromCharCode(0) + "b")', Date: '1766000000' } |

  Scenario: Mangopay sends GET only: another method is not a notification
    Given path 'hooks', 'mangopay'
    And request {}
    When method post
    Then assert responseStatus == 404 || responseStatus == 405
