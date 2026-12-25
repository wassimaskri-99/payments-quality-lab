@ignore
Feature: Reusable step — POST or DELETE as somebody, whatever the answer (arguments: verb, path, cookie or null, body; optional: key)

  Scenario:
    * configure headers = null
    Given url baseUrl + path
    And header Cookie = cookie
    And header Idempotency-Key = karate.get('key', null)
    And request body
    When method verb
    * configure cookies = null
