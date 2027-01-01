@smoke @regression
Feature: Sessions — sign in (POST /session), who am I (GET), sign out (DELETE)

  Background:
    * url baseUrl
    * callonce read('classpath:common/setup.feature')
    * def signIn = function(email, password){ return karate.call('classpath:common/sign-in.feature', { email: email, password: password }) }

  Scenario: sign in, read the session, sign out: the token then opens nothing, and signing out again is fine
    * def me = call read('classpath:common/session.feature')
    * match me.session == contract.schema('Session')
    * match me.session contains { role: 'user', email: '#(me.account.email)', payerId: '#(me.user.id)' }
    * configure headers = { Cookie: '#(me.cookie)' }
    Given path 'session'
    When method get
    Then status 200
    And match response == me.session
    Given path 'session'
    When method delete
    Then status 204
    And match karate.response.header('Set-Cookie') contains 'Max-Age=0'
    * configure cookies = null
    Given path 'session'
    When method get
    Then status 401
    And match response == contract.schema('Error')
    And match response.code == 'UNAUTHENTICATED'
    Given path 'session'
    When method delete
    Then status 204

  Scenario: no script reads the cookie, no other site sends it with a form, and it needs HTTPS
    * def me = call read('classpath:common/session.feature')
    Given path 'session'
    And request { email: '#(me.account.email)', password: '#(me.account.password)' }
    When method post
    Then status 200
    And match karate.response.header('Set-Cookie') == '#regex session=[A-Za-z0-9_-]{43}; Path=/; HttpOnly; SameSite=Lax; Secure'
    And match karate.response.header('Cache-Control') == 'no-store'

  Scenario: two sign-ins are two sessions: closing one leaves the other open
    * def me = call read('classpath:common/session.feature')
    * def other = signIn(me.account.email.toUpperCase(), me.account.password)
    * match other.cookie != me.cookie
    Given path 'session'
    And header Cookie = me.cookie
    When method delete
    Then status 204
    * configure cookies = null
    Given path 'session'
    And header Cookie = other.cookie
    When method get
    Then status 200

  Scenario: a wrong password and an unknown e-mail get the same answer
    * def me = call read('classpath:common/session.feature')
    * def wrong = signIn(me.account.email, data.password())
    * def unknown = signIn(data.email(), me.account.password)
    * match wrong.responseStatus == 401
    * match unknown.responseStatus == 401
    * match wrong.response == contract.schema('Error')
    * match wrong.response.code == 'INVALID_CREDENTIALS'
    * match unknown.response == wrong.response
    * match wrong.cookie == null

  Scenario: the 11th attempt on one e-mail is refused, even with the right password, and says how long to wait
    * def me = call read('classpath:common/session.feature')
    * def wrong = concurrent.post(baseUrl + '/session', {}, { email: me.account.email, password: data.password() }, 10)
    * match each wrong contains { status: 401 }
    * def res = signIn(me.account.email, me.account.password)
    * match res.responseStatus == 429
    * match res.response == contract.schema('Error')
    * match res.response.code == 'TOO_MANY_ATTEMPTS'
    * match data.headerOf(res, 'Retry-After') == '#regex [1-9][0-9]{0,2}'

  Scenario Outline: a body that is not a sign-in is refused with 400 — <case>
    Given path 'session'
    And request <body>
    When method post
    Then status 400
    And match response == contract.schema('Error')
    And match response.code == 'VALIDATION_ERROR'

    Examples:
      | case               | body                                                            |
      | no password        | { email: 'ada@example.com' }                                    |
      | no e-mail          | { password: 'x' }                                               |
      | an unknown field   | { email: 'ada@example.com', password: 'x', role: 'admin' }      |
      | password too long  | { email: 'ada@example.com', password: '#(data.passwordOfLength(129))' } |

  Scenario Outline: a page of another site cannot sign anybody in or out, nor pay — <method> /<path>
    Given path '<path>'
    And header Sec-Fetch-Site = 'cross-site'
    And request {}
    When method <method>
    Then status 403
    And match response == contract.schema('Error')
    And match response.code == 'FORBIDDEN'

    Examples:
      | method | path     |
      | post   | session  |
      | delete | session  |
      | post   | accounts |
      | post   | users    |
      | post   | payins   |
