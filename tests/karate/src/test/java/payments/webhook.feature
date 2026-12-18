@smoke @regression
Feature: Mangopay webhook — GET /hooks/mangopay?EventType=&RessourceId=&Date=

  # Mangopay needs a 200 within 2 seconds and retries the same notification until it gets one.
  # What happens on the bus (Kafka, ledger) is in events/ledger.feature (@kafka).

  Background:
    * url baseUrl
    * callonce read('classpath:common/setup.feature')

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

  Scenario Outline: boundary accepted — <case>
    Given path 'hooks', 'mangopay'
    And params { EventType: '<eventType>', RessourceId: '#(<rid>)', Date: '<date>' }
    When method get
    Then status 200

    Examples:
      | case                     | eventType              | rid                                               | date        |
      | 3-character EventType    | ABC                    | data.resourceId()                                 | 1766000000  |
      | 128-character resource   | PAYIN_NORMAL_SUCCEEDED | (data.resourceId() + data.repeat("x", 128)).substring(0, 128) | 1766000000 |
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

  Scenario: Mangopay sends GET only: another method is not a notification
    Given path 'hooks', 'mangopay'
    And request {}
    When method post
    Then assert responseStatus == 404 || responseStatus == 405
