@smoke @regression
Feature: Accounts — sign up with a password (POST /accounts)

  Background:
    * url baseUrl
    * callonce read('classpath:common/setup.feature')

  Scenario: signing up creates the payer, never gives the password back and opens no session; the same request is replayed
    * def account = data.account()
    * def key = data.key()
    Given path 'accounts'
    And header Idempotency-Key = key
    And request account
    When method post
    Then status 201
    And match response == contract.schema('User')
    And match response contains { firstName: '#(account.firstName)', lastName: '#(account.lastName)', email: '#(account.email)' }
    And match karate.response.header('Idempotent-Replayed') == 'false'
    And match karate.response.header('Set-Cookie') == null
    * def first = response
    Given path 'accounts'
    And header Idempotency-Key = key
    And request account
    When method post
    Then status 201
    And match karate.response.header('Idempotent-Replayed') == 'true'
    And match response == first

  Scenario: the key of somebody and their form, but another password: refused, and the first password still signs in
    * def account = data.account()
    * def key = data.key()
    Given path 'accounts'
    And header Idempotency-Key = key
    And request account
    When method post
    Then status 201
    Given path 'accounts'
    And header Idempotency-Key = key
    And request karate.merge(account, { password: data.password() })
    When method post
    Then status 422
    And match response == contract.schema('Error')
    And match response.code == 'IDEMPOTENCY_KEY_REUSED'
    * def signedIn = call read('classpath:common/sign-in.feature') { email: '#(account.email)', password: '#(account.password)' }
    * match signedIn.responseStatus == 200

  Scenario: the key and the form of somebody do not let anyone guess the password: 429 after 10 tries
    * def account = data.account()
    * def key = data.key()
    * def signUp = function(password){ return karate.call('classpath:common/send-as.feature', { verb: 'post', path: '/accounts', cookie: null, body: karate.merge(account, { password: password }), key: key }) }
    * match signUp(account.password).responseStatus == 201
    * def tries = karate.repeat(10, function(){ return signUp(data.password()).responseStatus })
    * match each tries == 422
    * def res = signUp(data.password())
    * match res.responseStatus == 429
    * match res.response == contract.schema('Error')
    * match res.response.code == 'TOO_MANY_ATTEMPTS'
    * match data.headerOf(res, 'Retry-After') == '#regex [1-9][0-9]{0,2}'

  Scenario: an e-mail that has an account, in another case: 409 EMAIL_ALREADY_USED
    * def me = call read('classpath:common/session.feature')
    Given path 'accounts'
    And header Idempotency-Key = data.key()
    And request karate.merge(data.account(), { email: me.account.email.toUpperCase() })
    When method post
    Then status 409
    And match response == contract.schema('Error')
    And match response.code == 'EMAIL_ALREADY_USED'

  Scenario: 5 identical sign-ups at the same time open one account
    * def results = concurrent.post(baseUrl + '/accounts', { 'Idempotency-Key': data.key() }, data.account(), 5)
    * match each results contains { status: 201 }
    * match karate.distinct(karate.map(results, function(r){ return r.body.id })) == '#[1]'

  Scenario Outline: the person signed in reads exactly what was typed — <case>
    * def account = karate.merge(data.account(), <changes>)
    * def me = call read('classpath:common/session.feature') { account: '#(account)' }
    * configure headers = { Cookie: '#(me.cookie)' }
    Given path 'users', me.user.id
    When method get
    Then status 200
    And match response == me.user
    And match response contains { firstName: '#(account.firstName)', lastName: '#(account.lastName)', email: '#(account.email)' }

    Examples:
      | case                                          | changes                                                                                             |
      | names of 100 characters, e-mail of 254        | { firstName: data.repeat('a', 100), lastName: data.repeat('b', 100), email: data.emailOfLength(254) } |
      | accents and non-Latin letters                 | { firstName: 'Zoé-Hélène', lastName: 'Ben Salah وسيم' }                                              |
      | password of 12 characters                     | { password: data.passwordOfLength(12) }                                                              |
      | password of 128 characters                    | { password: data.passwordOfLength(128) }                                                             |

  Scenario Outline: refused with 400, without repeating the password — <case>
    * def body = karate.merge(data.account(), <changes>)
    Given path 'accounts'
    And header Idempotency-Key = data.key()
    And request body
    When method post
    Then status 400
    And match response == contract.schema('Error')
    And match response.code == 'VALIDATION_ERROR'
    And match response.message !contains body.password + ''

    Examples:
      | case                       | changes                                  |
      | password of 11 characters  | { password: data.passwordOfLength(11) }  |
      | password of 129 characters | { password: data.passwordOfLength(129) } |
      | password as a number       | { password: 123456789012 }               |
      | a role chosen by oneself   | { role: 'admin' }                        |
      | an e-mail that is not one  | { email: 'ada@' }                        |

  Scenario: missing Idempotency-Key is refused
    Given path 'accounts'
    And request data.account()
    When method post
    Then status 400
    And match response.code == 'IDEMPOTENCY_KEY_REQUIRED'
