@ignore
Feature: Reusable step — sign up and sign in like a person (optional: account), returned as `user` (the payer), `session`, `cookie`

  # The public API only, so it works on a deployed environment too. The cookie is Secure: it is sent back over HTTP only when
  # the header is written by hand, with `configure headers = { Cookie: '#(me.cookie)' }`.
  Scenario:
    * url baseUrl
    * configure headers = null
    * def data = Java.type('support.TestData').INSTANCE
    * def account = karate.get('account', data.account())
    Given path 'accounts'
    And header Idempotency-Key = data.key()
    And request account
    When method post
    Then status 201
    * def user = response
    * def signedIn = call read('classpath:common/sign-in.feature') { email: '#(account.email)', password: '#(account.password)' }
    * match signedIn.responseStatus == 200
    * def session = signedIn.response
    * def cookie = signedIn.cookie
