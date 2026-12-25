@ignore
Feature: Reusable step — POST /session, whatever the answer (arguments: email, password); `cookie` when it opens a session

  Scenario:
    Given url baseUrl
    And path 'session'
    And request { email: '#(email)', password: '#(password)' }
    When method post
    * def cookie = responseCookies.session ? 'session=' + responseCookies.session.value : null
    # Karate would send it back by itself: who calls is always written in the scenario
    * configure cookies = null
