@ignore
Feature: Reusable step — start a card payment of a new payer and return it as `payin`, with the `cookie` of this payer (optional: key, requestId)

  Scenario:
    * url baseUrl
    * def data = Java.type('support.TestData').INSTANCE
    * def payer = call read('classpath:common/session.feature')
    * def cookie = payer.cookie
    * def payment = { payerId: '#(payer.user.id)', amount: { value: 2500, currency: 'EUR' }, returnUrl: 'http://localhost:5173/paiements/retour' }
    * configure headers = null
    Given path 'payins'
    And header Cookie = cookie
    And header Idempotency-Key = karate.get('key', data.key())
    And header X-Request-Id = karate.get('requestId', data.uuid())
    And request payment
    When method post
    Then status 201
    * def payin = response
