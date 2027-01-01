@smoke @regression
Feature: Security headers — on every response, success or error

  Background:
    * url baseUrl
    * callonce read('classpath:common/setup.feature')

  Scenario Outline: <case> — <status> with the security headers
    Given path <path>
    When method get
    Then status <status>
    And match karate.response.header('X-Content-Type-Options') == 'nosniff'
    And match karate.response.header('Referrer-Policy') == 'no-referrer'
    And match karate.response.header('Cache-Control') == 'no-store'
    And match karate.response.header('Content-Security-Policy') contains "default-src 'none'"
    And match karate.response.header('Content-Security-Policy') contains "frame-ancestors 'none'"

    Examples:
      | case             | path             | status |
      | a success        | 'health'         | 200    |
      | an invalid call  | 'hooks/mangopay' | 400    |
      | no session       | 'session'        | 401    |
      | an unknown route | 'no-such-route'  | 404    |
