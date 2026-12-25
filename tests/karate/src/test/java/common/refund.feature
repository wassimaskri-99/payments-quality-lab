@ignore
Feature: Reusable step — an admin asks for a refund, whatever the answer (arguments: payinId, cents, cookie; optional: key, currency)

  Scenario:
    * def data = Java.type('support.TestData').INSTANCE
    * configure headers = null
    Given url baseUrl
    And path 'admin', 'payins', payinId, 'refunds'
    And header Cookie = cookie
    And header Idempotency-Key = karate.get('key', data.key())
    And request { amount: { value: '#(cents)', currency: '#(karate.get("currency", "EUR"))' } }

    When method post
