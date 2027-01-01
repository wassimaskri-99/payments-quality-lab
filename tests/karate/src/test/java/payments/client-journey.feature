@smoke @regression
Feature: The journey of a real client — from the form to the payment result, with the accidents of real life

  # Prism answers GET /payins/{id} with random values, so the result of our own pay-in is in resilience/card-payin.feature.
  # Step 6 shows what the API does with notifications of a pay-in it did not create.

  Background:
    * url baseUrl
    * callonce read('classpath:common/setup.feature')

  Scenario Outline: <who> registers with a typo, double-clicks, comes back later; Mangopay then says the payment <outcome>
    * def key = data.key()
    * def payer = { firstName: '<firstName>', lastName: "<lastName>", email: '#(data.email())' }
    * def password = data.password()
    * def form = karate.merge(payer, { password: password })

    # 1. a typo in the email: refused, and the key is still free for the corrected form
    Given path 'accounts'
    And header Idempotency-Key = key
    And request karate.merge(form, { email: 'alex.smith@' })
    When method post
    Then status 400

    # 2. the corrected form, sent twice by a double click: one account
    * def clicks = concurrent.post(baseUrl + '/accounts', { 'Idempotency-Key': key }, form, 2)
    * match each clicks contains { status: 201 }
    * match clicks[0].body == clicks[1].body
    * def id = clicks[0].body.id

    # 3. the client comes back and signs in, wrong the first time: same person, nothing altered on the way
    * def signIn = function(typed){ return karate.call('classpath:common/sign-in.feature', { email: payer.email, password: typed }) }
    * match signIn(password + '!').responseStatus == 401
    * def cookie = signIn(password).cookie
    * configure headers = { Cookie: '#(cookie)' }
    Given path 'users', id
    When method get
    Then status 200
    And match response == contract.schema('User')
    And match response contains payer

    # 4. the payment starts: a double click makes one pay-in, waiting for the card on the page of Mangopay
    * def payment = { payerId: '#(id)', amount: { value: 4999, currency: 'EUR' }, returnUrl: 'http://localhost:5173/paiements/retour' }
    * def pays = concurrent.post(baseUrl + '/payins', { 'Idempotency-Key': data.key(), Cookie: cookie }, payment, 2)
    * match each pays contains { status: 201 }
    * match pays[0].body == pays[1].body
    * match pays[0].body contains { payerId: '#(id)', status: 'CREATED', redirectUrl: '#regex https?://.+' }

    # 5. the client signs out: the way back of the browser shows nothing any more
    Given path 'session'
    When method delete
    Then status 204
    Given path 'payins', pays[0].body.id
    When method get
    Then status 401

    # 6. Mangopay notifies another payment, then its result, then the result again (it had no answer in 2 s)
    * def rid = data.resourceId()
    * def notify =
      """
      function(type, date) {
        return karate.http(baseUrl + '/hooks/mangopay').param('EventType', type).param('RessourceId', rid).param('Date', date).get().body.status;
      }
      """
    * match notify('PAYIN_NORMAL_CREATED', '1766000000') == 'published'
    * match notify('<result>', '1766000090') == 'published'
    * match notify('<result>', '1766000090') == 'duplicate'

    Examples:
      | who           | firstName    | lastName  | outcome   | result                 |
      | Zoé-Hélène    | Zoé-Hélène   | Lefèvre   | succeeded | PAYIN_NORMAL_SUCCEEDED |
      | Seán O'Connor | Seán         | O'Connor  | failed    | PAYIN_NORMAL_FAILED    |
      | وسيم          | وسيم         | بن علي    | succeeded | PAYIN_NORMAL_SUCCEEDED |
