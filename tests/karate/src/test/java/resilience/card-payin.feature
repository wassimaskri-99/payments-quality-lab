@resilience @exclusive
Feature: Resilience — the result of a card payment: a notification is believed only when Mangopay confirms it

  Background:
    * if (!wiremockUrl) karate.fail('@resilience needs -DwiremockUrl: use npm run test:karate:resilience')
    * url baseUrl
    * callonce read('classpath:common/setup.feature')
    * call read('classpath:common/wiremock.feature@reset')
    * def mangopaySays = function(payin, status, resultCode){ karate.call('classpath:common/wiremock.feature@payinIs', { payin: payin, status: status, resultCode: resultCode }) }
    * def notify = function(payin, type, date){ return karate.call('classpath:common/notify.feature', { type: type, resourceId: payin.providerPayinId, date: date }) }

  Scenario Outline: <status> and confirmed — the payment shows it, the second notification is a duplicate
    * def started = call read('classpath:common/create-payin.feature')
    * def payin = started.payin
    * configure headers = { Cookie: '#(started.cookie)' }
    * mangopaySays(payin, '<status>', <resultCode>)
    * match notify(payin, 'PAYIN_NORMAL_<status>', '1766000090').response == { status: 'published' }
    * match notify(payin, 'PAYIN_NORMAL_<status>', '1766000090').response == { status: 'duplicate' }
    Given path 'payins', payin.id
    When method get
    Then status 200
    And match response == contract.schema('Payin')
    And match response contains { status: '<status>', failureCode: <failureCode> }

    Examples:
      | status    | resultCode | failureCode   |
      | SUCCEEDED | '000000'   | '#notpresent' |
      | FAILED    | '101101'   | '101101'      |

  Scenario: a forged SUCCEEDED while the client is still typing the card — refused, and the true one is accepted later
    * def started = call read('classpath:common/create-payin.feature')
    * def payin = started.payin
    * configure headers = { Cookie: '#(started.cookie)' }
    * mangopaySays(payin, 'CREATED', null)
    * def forged = notify(payin, 'PAYIN_NORMAL_SUCCEEDED', '1766000090')
    * match forged.responseStatus == 502
    * match forged.response == contract.schema('Error')
    Given path 'payins', payin.id
    When method get
    Then status 200
    And match response == payin
    * mangopaySays(payin, 'SUCCEEDED', '000000')
    * match notify(payin, 'PAYIN_NORMAL_SUCCEEDED', '1766000090').response == { status: 'published' }

  Scenario: a payment that succeeded stays so, whatever is notified afterwards
    * def started = call read('classpath:common/create-payin.feature')
    * def payin = started.payin
    * configure headers = { Cookie: '#(started.cookie)' }
    * mangopaySays(payin, 'SUCCEEDED', '000000')
    * match notify(payin, 'PAYIN_NORMAL_SUCCEEDED', '1766000090').responseStatus == 200
    * mangopaySays(payin, 'FAILED', '101101')
    * match notify(payin, 'PAYIN_NORMAL_FAILED', '1766000200').responseStatus == 200
    Given path 'payins', payin.id
    When method get
    Then status 200
    And match response.status == 'SUCCEEDED'
