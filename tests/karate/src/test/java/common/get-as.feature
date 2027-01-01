@ignore
Feature: Reusable step — GET as somebody, whatever the answer (arguments: path, cookie or null; optional: query)

  Scenario:
    * configure headers = null
    Given url baseUrl + path
    And header Cookie = cookie
    And params karate.get('query', {})
    When method get
