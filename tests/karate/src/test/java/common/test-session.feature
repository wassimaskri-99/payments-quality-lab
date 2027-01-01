@ignore
Feature: Reusable step — a session without a password, returned as `cookie` (arguments: role, and payerId for a user)

  # Only with TEST_HOOKS=1 (@test-hooks): for an admin, and for a payer of POST /users, who has no account.
  Scenario:
    Given url baseUrl
    And path '__test', 'sessions'
    And request karate.get('payerId') ? { role: role, payerId: payerId } : { role: role }
    When method post
    Then status 201
    * def cookie = 'session=' + responseCookies.session.value
    * configure cookies = null
